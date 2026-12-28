import type {
    ApiTokenSettingsToken,
    ApiTokenSettingsUpdateInput} from '@/components/settings/apiTokens/apiTokenSettingsController';
import { API_TOKEN_FULL_GRANT_V1, isApiTokenGrantCreationMachineCoveredV1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import type {
    ConnectedServiceBindingsV2} from '@happier-dev/protocol/connect/connected-service-bindings';
import type {
    ProviderBoundModelRef,
} from '@happier-dev/protocol/providers/selection/v1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import {
    buildEmbedParentGrantV1,
    deriveEmbedAccessFromGrantV1,
    type EmbedAccessV1,
    type EmbedConfigV1,
} from '@happier-dev/protocol/embed';

import { areApiTokenGrantsEqual, resolveApiTokenGrantDraftIssues } from '@/components/settings/apiTokens/grant/apiTokenGrantDraft';

/**
 * What Settings → Embeds edits. `access` is the enforced half, projected from and back into the one
 * parent grant (`deriveEmbedAccessFromGrantV1` / `buildEmbedParentGrantV1`); `config` is the embed's
 * presentation, listing organization and style. There is no third copy of either.
 */
export type EmbedDraft = Readonly<{
    label: string;
    access: EmbedAccessV1;
    config: EmbedConfigV1;
}>;

export type EmbedCreateBinding = Readonly<{ machineId: string; agentTargetKey: string }>;

/**
 * A new embed: can send, cannot approve, any model, the default permission mode only (so a browser
 * cannot skip the approvals the owner kept), no sites yet, no session creation.
 */
export const DEFAULT_EMBED_DRAFT: EmbedDraft = Object.freeze({
    label: '',
    access: Object.freeze({
        send: true,
        approve: false,
        changeModel: false,
        models: null,
        permissionModes: ['default'],
        sites: [],
        targets: null,
        create: null,
    }),
    config: Object.freeze({
        v: 1,
        ui: { attachments: true },
        newChat: null,
        organization: { folderId: null, tagIds: [] },
        style: null,
    }),
}) as EmbedDraft;

export function readEmbedDraft(summary: ApiTokenSettingsToken): EmbedDraft {
    return {
        label: summary.label,
        access: deriveEmbedAccessFromGrantV1(summary.grant),
        config: summary.embedConfig ?? DEFAULT_EMBED_DRAFT.config,
    };
}

/**
 * Session creation is one decision: `null` removes the creation grant and the new-chat choice with
 * it (the embed can then only show chats that exist). The placement is always the organization's.
 */
export function setEmbedSessions(draft: EmbedDraft, binding: EmbedCreateBinding | null): EmbedDraft {
    return {
        ...draft,
        access: {
            ...draft.access,
            create: binding === null ? null : {
                machineId: binding.machineId,
                agentTargetKey: binding.agentTargetKey,
                directory: 'managed',
                placement: draft.config.organization,
                ...(draft.access.create?.connectedServices === undefined
                    ? {}
                    : { connectedServices: draft.access.create.connectedServices }),
            },
        },
        config: binding === null ? { ...draft.config, newChat: null } : draft.config,
    };
}

/** A present value is an exact stored override; omission restores Account-default inheritance. */
export function setEmbedConnectedServices(
    draft: EmbedDraft,
    connectedServices: ConnectedServiceBindingsV2 | undefined,
): EmbedDraft {
    if (draft.access.create === null) return draft;
    const { connectedServices: _current, ...create } = draft.access.create;
    return {
        ...draft,
        access: {
            ...draft.access,
            create: connectedServices === undefined ? create : { ...create, connectedServices },
        },
    };
}

/** Off is the absent choice, so an Embed that never had it and one that turned it off are the same. */
export function setEmbedVisitorsMayStartComputer(draft: EmbedDraft, allowed: boolean): EmbedDraft {
    const { visitorsMayStartComputer: _current, ...config } = draft.config;
    return { ...draft, config: allowed ? { ...config, visitorsMayStartComputer: true } : config };
}

/** The new-chat composer is a host choice that needs session creation; without it the choice stays off. */
export function setEmbedNewChat(draft: EmbedDraft, enabled: boolean): EmbedDraft {
    const newChat = draft.access.create !== null && enabled ? { enabled: true } : null;
    return { ...draft, config: { ...draft.config, newChat } };
}

/**
 * A draft that cannot yet become a grant: "Only these" chats or models with none chosen (the grant
 * editor's own issues), or a reach that leaves out the computer new sessions run on.
 */
export function readEmbedDraftIssue(draft: EmbedDraft): 'targets_required' | 'models_required' | 'create_not_granted' | null {
    const { create, models } = draft.access;
    const targets = draft.access.targets ?? null;
    const issues = resolveApiTokenGrantDraftIssues({ ...API_TOKEN_FULL_GRANT_V1, targets, models });
    if (issues.includes('targets_required')) return 'targets_required';
    if (create !== null && !isApiTokenGrantCreationMachineCoveredV1({ create, targets })) return 'create_not_granted';
    return issues.includes('models_required') ? 'models_required' : null;
}

export function buildEmbedGrant(draft: EmbedDraft): ApiTokenGrantV1 {
    return buildEmbedParentGrantV1(draft.access, draft.config);
}

function sameJson(left: unknown, right: unknown): boolean {
    return left === right || sameStrictJsonValue(left, right, { omitUndefinedObjectMembers: true });
}

function isDraftRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function keepDraftChanges(previous: unknown, draft: unknown, fresh: unknown): unknown {
    if (sameJson(previous, draft)) return fresh;
    if (!isDraftRecord(previous) || !isDraftRecord(draft) || !isDraftRecord(fresh)) return draft;

    const fields = new Set([...Object.keys(previous), ...Object.keys(draft), ...Object.keys(fresh)]);
    const read = (record: Record<string, unknown>, key: string) => Object.hasOwn(record, key) ? record[key] : undefined;
    return Object.fromEntries([...fields].flatMap(key => {
        const value = keepDraftChanges(read(previous, key), read(draft, key), read(fresh, key));
        return value === undefined ? [] : [[key, value]];
    }));
}

/** Reapply edits to individual settings; arrays are a single choice in their picker. */
export function rebaseEmbedDraft(previous: EmbedDraft, draft: EmbedDraft, fresh: EmbedDraft): EmbedDraft {
    // All three inputs use the same schema; the merge selects corresponding fields from them.
    const rebased = keepDraftChanges(previous, draft, fresh) as EmbedDraft;
    // Edits inside an existing creation grant cannot re-enable creation after it was turned off.
    if (previous.access.create && fresh.access.create === null) {
        return {
            ...rebased,
            access: { ...rebased.access, create: null },
            config: { ...rebased.config, newChat: fresh.config.newChat },
        };
    }
    return rebased;
}

/** Whether saving the draft rebuilds the grant, which signs out open chats (they reconnect). */
export function isEmbedEnforcedEdit(original: ApiTokenSettingsToken, draft: EmbedDraft): boolean {
    if (readEmbedDraftIssue(draft)) return false;
    const baseline = readEmbedDraft(original);
    if (sameJson(baseline.access, draft.access)
        && (draft.access.create === null || sameJson(baseline.config.organization, draft.config.organization))) return false;
    return !areApiTokenGrantsEqual(original.grant, buildEmbedGrant(draft));
}

/**
 * The smallest update: the label if renamed, the grant only when the enforced options changed (a
 * grant change revokes the embed's children), the configuration only when it changed. `null` when
 * nothing changed.
 */
export function buildEmbedUpdateInput(
    original: ApiTokenSettingsToken,
    draft: EmbedDraft,
): ApiTokenSettingsUpdateInput | null {
    if (readEmbedDraftIssue(draft)) return null;
    const label = draft.label.trim();
    const update: {
        tokenId: string;
        label?: string;
        grant?: ApiTokenGrantV1;
        embedConfig?: EmbedConfigV1;
    } = { tokenId: original.tokenId };
    if (label !== original.label) update.label = label;
    if (isEmbedEnforcedEdit(original, draft)) update.grant = buildEmbedGrant(draft);
    if (!sameJson(readEmbedDraft(original).config, draft.config)) update.embedConfig = draft.config;
    return Object.keys(update).length > 1 ? update : null;
}

export type EmbedSummaryPart =
    | Readonly<{ kind: 'sites'; count: number }>
    | Readonly<{ kind: 'viewOnly' }>
    | Readonly<{ kind: 'approve' }>
    | Readonly<{ kind: 'send' }>
    | Readonly<{ kind: 'sendAndApprove' }>
    | Readonly<{ kind: 'models'; models: readonly ProviderBoundModelRef[] }>
    | Readonly<{ kind: 'folder'; folderId: string }>;

/**
 * A row's facts in the fixed order of plan 04 §6.2: sites → can send / can approve → models →
 * folder. Quiet defaults (any model, no folder) are omitted.
 */
export function listEmbedSummaryParts(embed: Pick<ApiTokenSettingsToken, 'grant' | 'embedConfig'>): readonly EmbedSummaryPart[] {
    const access = deriveEmbedAccessFromGrantV1(embed.grant);
    const config = embed.embedConfig ?? DEFAULT_EMBED_DRAFT.config;
    const parts: EmbedSummaryPart[] = [{ kind: 'sites', count: access.sites.length }];
    // Send and Approve are independent grants: approval without Send is never "View only".
    if (access.send) parts.push({ kind: access.approve ? 'sendAndApprove' : 'send' });
    else parts.push({ kind: access.approve ? 'approve' : 'viewOnly' });
    if (access.models !== null) parts.push({ kind: 'models', models: access.models });
    if (config.organization.folderId !== null) parts.push({ kind: 'folder', folderId: config.organization.folderId });
    return parts;
}
