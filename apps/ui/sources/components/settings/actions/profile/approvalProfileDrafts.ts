import * as React from 'react';
import type { ApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';

import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areSnapshotProjectionsEquivalent } from '@/sync/domains/state/structuralSharing';

/**
 * Edits to a saved profile's rules wait here until Save. `base` is the profile as it was when the first edit was made,
 * so Save can tell whether someone else changed it meanwhile. Memory only: the page and an Action's own page share one
 * draft while the app is open, and nothing is written before Save.
 */
export type ApprovalProfileDraft = Readonly<{ base: ApprovalProfileV1; profile: ApprovalProfileV1; saving: boolean }>;

const drafts = new Map<string, ApprovalProfileDraft>();
const listeners = new Set<() => void>();

const draftKey = (scope: ServerAccountScope, profileId: string) => `${serverAccountScopeKeySuffix(scope)}${profileId}`;
const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
};

/** A draft edits rules. Metadata comes from the current saved profile. */
export function pickApprovalProfileDraftRules(profile: ApprovalProfileV1) {
    const { unlistedDefault, actions, approvalWaivedSurfaces } = profile;
    return { unlistedDefault, actions, approvalWaivedSurfaces };
}

function rulesOf(profile: ApprovalProfileV1) {
    const { unlistedDefault, actions, approvalWaivedSurfaces } = pickApprovalProfileDraftRules(profile);
    return { off: unlistedDefault === 'off', actions: actions ?? {}, waived: approvalWaivedSurfaces ?? {} };
}

export function haveSameApprovalProfileRules(left: ApprovalProfileV1, right: ApprovalProfileV1): boolean {
    return left === right || areSnapshotProjectionsEquivalent(rulesOf(left), rulesOf(right));
}

export function readApprovalProfileDraft(scope: ServerAccountScope | null, profileId: string | null): ApprovalProfileDraft | null {
    return scope && profileId ? drafts.get(draftKey(scope, profileId)) ?? null : null;
}

/** Hold an edited profile. An edit that ends where it started leaves nothing to save. */
export function holdApprovalProfileDraft(scope: ServerAccountScope, saved: ApprovalProfileV1, edited: ApprovalProfileV1): void {
    const key = draftKey(scope, saved.id);
    const current = drafts.get(key);
    const base = current?.base ?? saved;
    const saving = current?.saving ?? false;
    if (!saving && haveSameApprovalProfileRules(base, edited)) {
        if (!drafts.delete(key)) return;
    } else drafts.set(key, { base, profile: edited, saving });
    for (const listener of [...listeners]) listener();
}

export function discardApprovalProfileDraft(scope: ServerAccountScope, profileId: string, expected?: ApprovalProfileDraft): void {
    const key = draftKey(scope, profileId);
    if (expected && drafts.get(key) !== expected) return;
    if (drafts.delete(key)) for (const listener of [...listeners]) listener();
}

export function beginApprovalProfileDraftSave(scope: ServerAccountScope, draft: ApprovalProfileDraft): boolean {
    const key = draftKey(scope, draft.profile.id);
    if (draft.saving || drafts.get(key) !== draft) return false;
    drafts.set(key, { ...draft, saving: true });
    for (const listener of [...listeners]) listener();
    return true;
}

/** Later edits are clean only if they match the baseline that actually survived the Save. */
export function finishApprovalProfileDraftSave(scope: ServerAccountScope, submitted: ApprovalProfileDraft, saved: boolean): void {
    const key = draftKey(scope, submitted.profile.id);
    const current = drafts.get(key);
    if (!current?.saving) return;
    const base = saved ? submitted.profile : submitted.base;
    if (haveSameApprovalProfileRules(current.profile, base)) drafts.delete(key);
    else drafts.set(key, { base, profile: current.profile, saving: false });
    for (const listener of [...listeners]) listener();
}

export function useApprovalProfileDraft(scope: ServerAccountScope | null, profileId: string | null): ApprovalProfileDraft | null {
    const read = () => readApprovalProfileDraft(scope, profileId);
    return React.useSyncExternalStore(subscribe, read, read);
}

export type ApprovalProfileDraftChanges = Readonly<{
    /** Newly listed, changed while listed, and back to the default. */
    added: readonly string[];
    changed: readonly string[];
    reset: readonly string[];
    defaultChanged: boolean;
}>;

/** Which Actions a draft touches, by its stored rows: an unedited row keeps its identity, so this stays cheap per edit. */
export function listApprovalProfileDraftChanges({ base, profile }: ApprovalProfileDraft): ApprovalProfileDraftChanges {
    const ids = new Set([base, profile].flatMap(({ actions, approvalWaivedSurfaces }) =>
        [...Object.keys(actions ?? {}), ...Object.keys(approvalWaivedSurfaces ?? {})]));
    const names = (source: ApprovalProfileV1, id: string) => source.actions?.[id] !== undefined || source.approvalWaivedSurfaces?.[id] !== undefined;
    const same = (left: unknown, right: unknown) => left === right || areSnapshotProjectionsEquivalent(left ?? null, right ?? null);
    const added: string[] = [];
    const changed: string[] = [];
    const reset: string[] = [];
    for (const id of ids) {
        if (!names(base, id)) added.push(id);
        else if (!names(profile, id)) reset.push(id);
        else if (!same(base.actions?.[id], profile.actions?.[id])
            || !same(base.approvalWaivedSurfaces?.[id], profile.approvalWaivedSurfaces?.[id])) changed.push(id);
    }
    return { added, changed, reset, defaultChanged: rulesOf(base).off !== rulesOf(profile).off };
}
