import type { AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';

export type AccountSettingsUpgradeFailure = 'changed' | 'refused' | 'unavailable';

export class AccountSettingsUpgradeRefused extends Error {
    constructor(readonly code: unknown) {
        super('Account Settings upgrade refused');
    }
}

/** The Home gave no answer, so this opening has not decided yet. */
export class AccountSettingsUpgradeUnreachable extends Error {
    constructor() { super('Account Settings upgrade had no answer'); }
}

/** `pending` tries again with the next sync; `deferred` is over until the App opens again, and holds nothing back. */
export type AccountSettingsUpgradeOpening = { state: 'pending' | 'awaiting-sign-in' | 'ready' | 'deferred';
    /** This device's Account key setup is over. Until then an encrypted 0.2 Account can't take a new secret, and the opening waits. */
    keySetupSettled?: true;
    /** The start-up profile named the GitHub account 0.2 used by itself. */
    releasedGithubAccountId?: string;
    /** Earlier Settings were asked for tags 0.2 dropped; a missing answer waits for the next App start. */
    earlierTagsAsked?: true };

export type RetainedAccountSettingsUpgradeItem = Readonly<{
    kind: 'profile' | 'mcp' | 'notification' | 'acp' | 'voice' | 'inference';
    id: string;
    name: string;
    reason: 'secret-unavailable' | 'unreadable';
}>;

const noRetainedItems: readonly RetainedAccountSettingsUpgradeItem[] = [];
let retained: Readonly<{ scope: AccountSettingsScope; version: number; items: readonly RetainedAccountSettingsUpgradeItem[] }> | null = null;
let failure: Readonly<{ scope: AccountSettingsScope; reason: AccountSettingsUpgradeFailure }> | null = null;
const listeners = new Set<() => void>();

function matchesScope(a: AccountSettingsScope | undefined, b: AccountSettingsScope): boolean {
    return a?.accountId === b.accountId && areServerProfileIdentifiersEquivalent(a.serverId, b.serverId);
}

export function publishRetainedAccountSettingsUpgradeItems(
    scope: AccountSettingsScope, version: number, items: readonly RetainedAccountSettingsUpgradeItem[],
): void {
    if (!items.length && !retained) return;
    retained = items.length ? { scope, version, items } : null;
    for (const listener of listeners) listener();
}

export function readRetainedAccountSettingsUpgradeCapture(scope: AccountSettingsScope | null) {
    return retained && scope && matchesScope(retained.scope, scope) ? retained : null;
}

export function readRetainedAccountSettingsUpgradeItems(scope: AccountSettingsScope | null): readonly RetainedAccountSettingsUpgradeItem[] {
    return readRetainedAccountSettingsUpgradeCapture(scope)?.items ?? noRetainedItems;
}

export function publishAccountSettingsUpgradeFailure(scope: AccountSettingsScope, reason: AccountSettingsUpgradeFailure | null): void {
    if (failure?.reason === reason && matchesScope(failure.scope, scope)) return;
    if (!failure && reason === null) return;
    failure = reason ? { scope, reason } : null;
    for (const listener of listeners) listener();
}

export function readAccountSettingsUpgradeFailure(scope: AccountSettingsScope | null): AccountSettingsUpgradeFailure | null {
    return failure && scope && matchesScope(failure.scope, scope) ? failure.reason : null;
}

export function subscribeAccountSettingsUpgradeFailure(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
