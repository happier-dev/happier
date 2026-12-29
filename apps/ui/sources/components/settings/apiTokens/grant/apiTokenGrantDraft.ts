import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import type { ReadableApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import {
    API_TOKEN_FULL_GRANT_V1,
    ApiTokenGrantOriginV1Schema,
    ApiTokenGrantV1Schema,
    isApiTokenGrantActionAllowedV1,
    materializeApiTokenApprovalProfileGrantV1,
    readApiTokenDeployChoiceV1,
    withCurrentApiTokenDeployChoiceV1,
    type ApiTokenGrantV1,
} from '@happier-dev/protocol/auth/apiTokenGrant';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ProviderBoundModelRef } from '@happier-dev/protocol/providers/model-selection';

import type { ActionPickerSelection } from '@/components/settings/actions/picker/actionPickerSelection';

/**
 * The draft a person edits in the grant editor is the protocol grant itself: every edit produces a
 * complete `ApiTokenGrantV1`, and the protocol schema decides whether it can be sent. Fields the
 * editor does not show (`permissionModes`, `create`) pass through untouched, so Settings → Embeds
 * can own them on the same value.
 */

/** Where a newly limited token starts: nothing to do until actions are chosen; everything else open. */
export const API_TOKEN_LIMITED_GRANT_START_V1 = Object.freeze({
    ...API_TOKEN_FULL_GRANT_V1,
    actions: Object.freeze({ families: [], ids: [] }),
});

/** Every read Action within the Account's settings: the built-in Read only profile and no other limit. */
export const API_TOKEN_READ_ONLY_GRANT_V1: ApiTokenGrantV1 = Object.freeze({
    ...API_TOKEN_FULL_GRANT_V1,
    approvalProfile: Object.freeze({ profileId: READ_ONLY_APPROVAL_PROFILE_ID }),
});

export type ApiTokenGrantDraftIssue = 'actions_required' | 'automations_required' | 'targets_required' | 'models_required';

/** What still blocks sending the grant, in editor order. Empty means the protocol accepts it. */
export function resolveApiTokenGrantDraftIssues(grant: ApiTokenGrantV1): readonly ApiTokenGrantDraftIssue[] {
    const issues: ApiTokenGrantDraftIssue[] = [];
    // A saved profile may name nothing yet; its key simply runs nothing.
    if (!grant.approvalProfile && grant.actions && grant.actions.families.length === 0 && grant.actions.ids.length === 0) issues.push('actions_required');
    if (grant.automationIds && grant.automationIds.length === 0) issues.push('automations_required');
    if (grant.targets && grant.targets.sessions.length === 0 && grant.targets.machines.length === 0 && !grant.targets.environments?.length) issues.push('targets_required');
    if (grant.models && grant.models.length === 0) issues.push('models_required');
    return issues;
}

/** The one validity decision: the protocol schema the Home also applies. */
export function isApiTokenGrantDraftSendable(grant: ApiTokenGrantV1): boolean {
    return ApiTokenGrantV1Schema.safeParse(grant).success;
}

const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i;

export type ApiTokenGrantOriginInputResult =
    | Readonly<{ ok: true; origin: string }>
    | Readonly<{ ok: false; reason: 'empty' | 'invalid' | 'duplicate' }>;

/**
 * Reads a website a person typed into the origin the grant stores. A bare host means HTTPS (HTTP for
 * loopback, where local development servers live); anything after the host is dropped because
 * browsers send only the origin. The protocol origin schema is the only acceptance rule.
 */
export function readApiTokenGrantOriginInput(input: string, existing: readonly string[]): ApiTokenGrantOriginInputResult {
    const trimmed = input.trim();
    if (!trimmed) return { ok: false, reason: 'empty' };
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
        ? trimmed
        : `${LOOPBACK_HOST.test(trimmed) ? 'http' : 'https'}://${trimmed}`;
    let origin: string;
    try {
        origin = new URL(withScheme).origin;
    } catch {
        return { ok: false, reason: 'invalid' };
    }
    if (!ApiTokenGrantOriginV1Schema.safeParse(origin).success) return { ok: false, reason: 'invalid' };
    if (existing.includes(origin)) return { ok: false, reason: 'duplicate' };
    return { ok: true, origin };
}

function toggle<T>(list: readonly T[], item: T, key: (value: T) => string = String): T[] {
    const itemKey = key(item);
    return list.some((entry) => key(entry) === itemKey)
        ? list.filter((entry) => key(entry) !== itemKey)
        : [...list, item];
}

/** Choosing Actions by hand ends the profile binding, along with the rules and the stopped state that came from it. */
function withoutApprovalProfile(grant: ApiTokenGrantV1): ApiTokenGrantV1 {
    if (!grant.approvalProfile) return grant;
    const { approvalProfile: _profile, approvalProfileUpdating: _updating, approvalProfileUnavailable: _unavailable,
        actionPolicy: _rows, ...own } = grant;
    return own;
}

export function setApiTokenGrantAllActions(grant: ApiTokenGrantV1, all: boolean): ApiTokenGrantV1 {
    if (!grant.approvalProfile && all === (grant.actions === null)) return grant;
    return withCurrentApiTokenDeployChoiceV1({ ...withoutApprovalProfile(grant), actions: all ? null : { families: [], ids: [] } });
}

/** The person's own profile decides the Actions, at the revision they see here; the key's other limits stay. */
export function setApiTokenGrantProfile(grant: ApiTokenGrantV1, row: ReadableApprovalProfileV1): ApiTokenGrantV1 {
    return materializeApiTokenApprovalProfileGrantV1(grant, row);
}

/** What a key's own Actions are called through: Ask first set in the picker covers both. */
const KEY_SURFACES = ['api', 'mcp'] as const;

/** Its answer in the picker is the Automatic or Ask of the Deploys row, saved as `deployApproval` and never as a row. */
const DEPLOY_ACTION_ID = 'deployments.deploy';

/**
 * The picker's answer for a key of its own. A stored row stays as long as its Action is still selected, a whole group's
 * included, whatever made it (the API, the CLI, an agent): the picker shows no Off and no per-surface answer, so it never
 * drops one. Only an Ask first the person changed here is written, on the two surfaces a key calls through; Allowed needs
 * no row, since picking the Action is itself the person's yes for this key.
 */
export function setApiTokenGrantSelection(grant: ApiTokenGrantV1, selection: ActionPickerSelection): ApiTokenGrantV1 {
    const { actionPolicy: stored, deployApproval: _choice, ...own } = withoutApprovalProfile(grant);
    const actions = { families: [...selection.families], ids: [...selection.ids] };
    const selected = { ...API_TOKEN_FULL_GRANT_V1, actions };
    // An exact pick answers at once; only an Action a whole group may cover asks the grant owner.
    const picked = new Set(selection.ids);
    const stillSelected = (id: string) => picked.has(id) || isApiTokenGrantActionAllowedV1(selected, id);
    const before = readApiTokenGrantSelection(grant).modes ?? {};
    const rows: Record<string, NonNullable<ApiTokenGrantV1['actionPolicy']>[string]> = {};
    for (const [id, row] of Object.entries(stored ?? {})) {
        if (stillSelected(id)) rows[id] = row;
    }
    for (const [id, mode] of Object.entries(selection.modes ?? {})) {
        if (mode === (before[id] ?? 'allowed') || !stillSelected(id)) continue;
        const { approvalRequiredSurfaces: asks = [], ...rest } = rows[id] ?? {};
        const others = asks.filter((surface) => !(KEY_SURFACES as readonly string[]).includes(surface));
        const next = mode === 'ask_first' && id !== DEPLOY_ACTION_ID ? [...others, ...KEY_SURFACES].sort() : others;
        const row = { ...rest, ...(next.length > 0 ? { approvalRequiredSurfaces: next } : {}) };
        if (Object.keys(row).length > 0) rows[id] = row; else delete rows[id];
    }
    // Picking the deploy is a yes like any other pick, so it starts on Automatic; an Ask stays until the person changes it.
    const automatic = (selection.modes?.[DEPLOY_ACTION_ID] ?? before[DEPLOY_ACTION_ID] ?? 'allowed') === 'allowed';
    return withCurrentApiTokenDeployChoiceV1({ ...own, actions, ...(Object.keys(rows).length > 0 ? { actionPolicy: rows } : {}),
        ...(automatic ? { deployApproval: 'automatic' as const } : {}) });
}

export function readApiTokenGrantSelection(grant: ApiTokenGrantV1): ActionPickerSelection {
    if (grant.approvalProfile) return API_TOKEN_LIMITED_GRANT_START_V1.actions;
    const modes = Object.fromEntries(Object.entries(grant.actionPolicy ?? {}).flatMap(([id, row]) =>
        row.approvalRequiredSurfaces?.some((surface) => (KEY_SURFACES as readonly string[]).includes(surface)) ? [[id, 'ask_first' as const]] : []));
    return { ...(grant.actions ?? { families: [], ids: [] }),
        modes: { ...modes, ...(readApiTokenDeployChoiceV1(grant) === 'ask' ? { [DEPLOY_ACTION_ID]: 'ask_first' as const } : {}) } };
}

export function setApiTokenGrantAllTargets(grant: ApiTokenGrantV1, all: boolean): ApiTokenGrantV1 {
    if (all === (grant.targets === null)) return grant;
    return { ...grant, targets: all ? null : { sessions: [], machines: [] } };
}

export function toggleApiTokenGrantTarget(
    grant: ApiTokenGrantV1,
    target: Readonly<
        | { kind: 'session'; sessionId: string }
        | { kind: 'machine'; machineId: string }
        | { kind: 'environment'; environmentId: string }
    >,
): ApiTokenGrantV1 {
    const targets = grant.targets ?? { sessions: [], machines: [] };
    return {
        ...grant,
        targets: target.kind === 'session'
            ? { ...targets, sessions: toggle(targets.sessions, target.sessionId) }
            : target.kind === 'machine'
                ? { ...targets, machines: toggle(targets.machines, target.machineId) }
                : { ...targets, environments: toggle(targets.environments ?? [], target.environmentId) },
    };
}

export function apiTokenGrantModelKey(ref: ProviderBoundModelRef): string {
    return JSON.stringify([ref.agentTargetKey, ref.providerConnectionId, ref.modelId]);
}

export function setApiTokenGrantAnyModel(grant: ApiTokenGrantV1, any: boolean): ApiTokenGrantV1 {
    if (any === (grant.models === null)) return grant;
    return { ...grant, models: any ? null : [] };
}

export function toggleApiTokenGrantModel(grant: ApiTokenGrantV1, ref: ProviderBoundModelRef): ApiTokenGrantV1 {
    return { ...grant, models: toggle(grant.models ?? [], ref, apiTokenGrantModelKey) };
}

/** The Action whose operand the Automation restriction narrows. */
export const API_TOKEN_GRANT_RUN_NOW_ACTION_ID = 'workflow.trigger.run_now';

/**
 * The Automation choice belongs beside the actions while the token can run an Automation now, and
 * stays while a restriction exists so a person can see and remove it.
 */
export function apiTokenGrantOffersAutomations(grant: ApiTokenGrantV1): boolean {
    return grant.automationIds != null || isApiTokenGrantActionAllowedV1(grant, API_TOKEN_GRANT_RUN_NOW_ACTION_ID);
}

/** Whether the token can send messages to a Session, which its Agent carries out with the owner's access. */
export function apiTokenGrantSendsMessages(grant: ApiTokenGrantV1): boolean {
    return isApiTokenGrantActionAllowedV1(grant, SESSION_MESSAGE_SEND_ACTION_ID_V1);
}

export function setApiTokenGrantAnyAutomation(grant: ApiTokenGrantV1, any: boolean): ApiTokenGrantV1 {
    if (any === (grant.automationIds == null)) return grant;
    return { ...grant, automationIds: any ? null : [] };
}

export function toggleApiTokenGrantAutomation(grant: ApiTokenGrantV1, automationId: string): ApiTokenGrantV1 {
    return { ...grant, automationIds: toggle(grant.automationIds ?? [], automationId) };
}

/** The Deploys row's answer: the same one the picker gives for the deploy, on a key that follows a profile too. */
export function setApiTokenGrantDeployApproval(grant: ApiTokenGrantV1, approval: 'automatic' | 'ask'): ApiTokenGrantV1 {
    if (grant.approvalProfile) {
        const { deployApproval: _choice, ...ask } = grant;
        return approval === 'automatic' ? { ...ask, deployApproval: 'automatic' } : ask;
    }
    const selection = readApiTokenGrantSelection(grant);
    return setApiTokenGrantSelection(grant, { ...selection,
        modes: { ...selection.modes, [DEPLOY_ACTION_ID]: approval === 'automatic' ? 'allowed' : 'ask_first' } });
}

/** The chosen profile asks before a deploy, so Automatic on the key can't answer it. */
export function apiTokenGrantProfileAsksToDeploy(grant: ApiTokenGrantV1): boolean {
    return grant.approvalProfile !== undefined && KEY_SURFACES.some((surface) =>
        grant.actionPolicy?.[DEPLOY_ACTION_ID]?.approvalRequiredSurfaces?.includes(surface));
}

/** Whether the Deploys choice means something here: the token names the deploy and can reach an Environment. */
export function apiTokenGrantOffersDeployChoice(grant: ApiTokenGrantV1): boolean {
    return readApiTokenDeployChoiceV1(grant) !== null && (grant.targets === null || Boolean(grant.targets.environments?.length));
}

export function setApiTokenGrantApprove(grant: ApiTokenGrantV1, approve: boolean): ApiTokenGrantV1 {
    return grant.approve === approve ? grant : { ...grant, approve };
}

export function addApiTokenGrantOrigin(grant: ApiTokenGrantV1, origin: string): ApiTokenGrantV1 {
    return grant.origins.includes(origin) ? grant : { ...grant, origins: [...grant.origins, origin] };
}

export function removeApiTokenGrantOrigin(grant: ApiTokenGrantV1, origin: string): ApiTokenGrantV1 {
    return grant.origins.includes(origin) ? { ...grant, origins: grant.origins.filter((entry) => entry !== origin) } : grant;
}

/** Structural equality over the fields a person can change, so Save knows whether anything did. */
export function areApiTokenGrantsEqual(left: ApiTokenGrantV1, right: ApiTokenGrantV1): boolean {
    return sameStrictJsonValue(canonicalGrant(left), canonicalGrant(right), { omitUndefinedObjectMembers: true });
}

function canonicalGrant(grant: ApiTokenGrantV1) {
    const sorted = (values: readonly string[]) => [...values].sort();
    return {
        ...grant,
        ...(grant.actionPolicy ? { actionPolicy: Object.entries(grant.actionPolicy).sort(([left], [right]) => left.localeCompare(right)) } : {}),
        actions: grant.actions ? { families: sorted(grant.actions.families), ids: sorted(grant.actions.ids) } : null,
        targets: grant.targets ? { sessions: sorted(grant.targets.sessions), machines: sorted(grant.targets.machines), environments: sorted(grant.targets.environments ?? []) } : null,
        origins: sorted(grant.origins),
        models: grant.models ? sorted(grant.models.map(apiTokenGrantModelKey)) : null,
        automationIds: grant.automationIds ? sorted(grant.automationIds) : null,
        permissionModes: grant.permissionModes ? sorted(grant.permissionModes) : null,
    };
}
