import type { AccountSignIn, LegacySignInsStatus } from '@happier-dev/protocol/auth/accountSignIns';
import {
    ACCOUNT_SIGN_INS_ACCOUNT_CHANGE_ENTITY_ID_V1,
    HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1,
    isAccountCurrentnessEntityIdV1,
    TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1,
} from '@happier-dev/protocol/changes';
import type { AccountSecurityGetResponseV1 } from '@happier-dev/protocol/auth/accountSecurity';
import { readServerEnabledBit } from '@happier-dev/protocol/features/serverEnabledBit';

import { readKnownServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';

import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { retainKeyedRows } from '@/sync/domains/state/structuralSharing';
import { subscribeHomeAccountChange, subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { captureActiveServerAccountScopeCurrentness, captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

/**
 * The one client-side holder of the Account Security projection (encryption mode, sign-in email,
 * password enrolment) for the signed-in Account on the focused Home.
 *
 * Every reader goes through `readAccountSecurityProjection`, so concurrent readers of the same scope
 * (the Account page and the security page, or a remount) share one request, and a page that opens
 * after a read starts from the last-known answer instead of an empty section. It is memory-only and
 * holds one scope: a projection read for one Account/Home is never offered to another.
 */
export type AccountSignInsProjection = Readonly<{
    rows: readonly AccountSignIn[];
    legacySignIns: LegacySignInsStatus;
    upgradeBlockingMachineIds?: readonly string[];
}>;

type SignInsReader = Readonly<{ includeUpgradeBlockers: boolean; changed(): void; refresh(): void }>;
type SignInsRead = Readonly<{ includeUpgradeBlockers: boolean; promise: Promise<void> }>;
type SignInsState = {
    credentialKey: string | undefined;
    snapshot: AccountSignInsProjection | null;
    current: boolean;
    inFlight: SignInsRead | null;
    handledNoticeIds: Set<string>;
    readers: Set<SignInsReader>;
};

type Entry = {
    scopeKey: string;
    projection: AccountSecurityGetResponseV1 | null;
    projectionCurrent: boolean;
    /** The last refresh of a held answer failed; stays set until a later read succeeds. */
    refreshFailed: boolean;
    projectionReaders: Set<() => void>;
    signIns: SignInsState | null;
    dispose(): void;
    inFlight: Promise<AccountSecurityGetResponseV1> | null;
    /** Sequence of the newest read; only the newest read may replace the last-known answer. */
    latest: number;
};

let entry: Entry | null = null;

function serverIdFromScopeKey(scopeKey: string): string {
    return scopeKey.slice(0, scopeKey.indexOf('\u0000'));
}

function invalidateProjection(current: Entry): void {
    current.projectionCurrent = false;
    current.latest += 1;
    current.inFlight = null;
    for (const refresh of current.projectionReaders) refresh();
}

function openEntry(scopeKey: string): Entry {
    entry?.dispose();
    const serverId = serverIdFromScopeKey(scopeKey);
    const lifetime = captureActiveServerAccountScopeLifetime();
    const current: Entry = {
        scopeKey, projection: null, projectionCurrent: false, refreshFailed: false, projectionReaders: new Set(),
        signIns: null, inFlight: null, latest: 0,
        dispose() {
            stopChanges();
            stopRetirement();
            if (entry === current) entry = null;
            current.projectionReaders.clear();
            for (const reader of current.signIns?.readers ?? []) reader.changed();
        },
    };
    const stopChanges = subscribeHomeAccountChange(event => {
        if (!areServerProfileIdentifiersEquivalent(event.serverId, serverId)) return;
        // The focused Home's consumed page carries the committed change after its socket wake.
        if (event.source === 'socket' && event.changesCatchUp) return;
        if (event.settingsDocumentChange === 'only') return;
        const accountChange = event.changeKinds?.includes('account') === true;
        // Linked identities and Home authentication policy can change the Account's ways in.
        if (!event.changeKinds || (accountChange && (!event.entityIds || event.entityIds.some(id =>
            isAccountCurrentnessEntityIdV1(id) || id === HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1)))) {
            invalidateProjection(current);
        }
        const signIns = current.signIns;
        if (!signIns) return;
        const affectsSignIns = accountChange && (!event.entityIds || event.entityIds.some(id =>
            id === ACCOUNT_SIGN_INS_ACCOUNT_CHANGE_ENTITY_ID_V1
            || isAccountCurrentnessEntityIdV1(id)
            || id === HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1
            || id === TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1));
        const affectsMembership = !event.changeKinds || affectsSignIns;
        if (affectsMembership || event.changeKinds?.includes('machine')) {
            signIns.current = false;
            if (affectsMembership || signIns.inFlight?.includeUpgradeBlockers) signIns.inFlight = null;
            for (const reader of signIns.readers) {
                if (affectsMembership || reader.includeUpgradeBlockers) reader.refresh();
            }
        }
    });
    // A Home credential can serve Security before Sync applies its Account scope.
    // In that case bind the projection to the Home's Account departure instead.
    const stopRetirement = lifetime
        ? lifetime.onRetire(() => current.dispose()).dispose
        : subscribeHomeCredentialChange((event, { accountLeft }) => {
            if (accountLeft && areServerProfileIdentifiersEquivalent(event.serverId, serverId)) current.dispose();
        });
    entry = current;
    return current;
}

export function accountSecurityProjectionScopeKey(serverId: string, accountId: string): string {
    return `${serverId}\u0000${accountId}`;
}

/** The initiating App can refresh as soon as the Home acknowledges the migration. */
export function invalidateAccountSecurityProjectionAfterEncryptionMigration(
    scope: ServerAccountScope,
    mode: AccountSecurityGetResponseV1['encryptionMode'],
): void {
    const current = entry;
    if (!current) return;
    const serverId = serverIdFromScopeKey(current.scopeKey);
    if (current.scopeKey !== accountSecurityProjectionScopeKey(serverId, scope.accountId)
        || !areServerProfileIdentifiersEquivalent(serverId, scope.serverId)) return;
    // A previous mode is no longer a valid fallback if the refresh fails.
    if (current.projection?.encryptionMode !== mode) current.projection = null;
    invalidateProjection(current);
}

export function observeAccountSecurityProjection(scopeKey: string, refresh: () => void): () => void {
    const current = entry?.scopeKey === scopeKey ? entry : openEntry(scopeKey);
    current.projectionReaders.add(refresh);
    return () => { current.projectionReaders.delete(refresh); };
}

/** Advisory confirmation copy requires the current projection for this exact scope. */
export function readEncryptionOffSignInWarning(scope: Readonly<{ serverId: string; accountId: string }>): string | undefined {
    return getCurrentAccountSecurityProjection(accountSecurityProjectionScopeKey(scope.serverId, scope.accountId))?.encryptionOffSignInWarning;
}

/** The last projection read for this exact scope, or null. */
export function getLastKnownAccountSecurityProjection(scopeKey: string): AccountSecurityGetResponseV1 | null {
    return entry?.scopeKey === scopeKey ? entry.projection : null;
}

/** The same answer, or null once the Home reported a change that has not been read yet. */
export function getCurrentAccountSecurityProjection(scopeKey: string): AccountSecurityGetResponseV1 | null {
    return entry?.scopeKey === scopeKey && entry.projectionCurrent ? entry.projection : null;
}

/** Whether the last-known answer is only still shown because refreshing it failed. */
export function hasAccountSecurityProjectionRefreshFailed(scopeKey: string): boolean {
    return entry?.scopeKey === scopeKey && entry.refreshFailed;
}

/**
 * Reads the settled projection for `scopeKey` or joins a read already in flight for that scope. The
 * answer becomes the scope's last-known projection. A failure leaves the last-known answer in place
 * for the caller to decide how to present it; it never clears it to an empty state.
 */
export function readAccountSecurityProjection(
    scopeKey: string,
    read: (signal: AbortSignal) => Promise<AccountSecurityGetResponseV1>,
    options: Readonly<{ fresh?: boolean }> = {},
): Promise<AccountSecurityGetResponseV1> {
    const current = entry?.scopeKey === scopeKey ? entry : openEntry(scopeKey);
    // A read after a mutation must not join a read that started before it.
    if (options.fresh !== true) {
        if (current.inFlight) return current.inFlight;
        if (current.projectionCurrent && current.projection) return Promise.resolve(current.projection);
    }
    current.projectionCurrent = false;
    const sequence = ++current.latest;
    const lifetime = captureActiveServerAccountScopeCurrentness();
    const controller = new AbortController();
    const retirement = lifetime.onRetire(() => {
        if (current.latest === sequence) current.inFlight = null;
        controller.abort();
    });
    const load = async () => {
        const projection = await read(controller.signal).catch((error: unknown) => {
            if (current.latest === sequence && current.projection) current.refreshFailed = true;
            throw error;
        });
        if (entry === current && lifetime.isCurrent()) {
            if (current.latest === sequence) {
                const recovered = current.refreshFailed;
                current.projection = projection;
                current.projectionCurrent = true;
                current.refreshFailed = false;
                // Every view that said the refresh failed takes this answer, whoever asked for it.
                if (recovered) for (const refresh of current.projectionReaders) refresh();
                return projection;
            }
            if (current.inFlight) return current.inFlight;
            if (current.projectionCurrent && current.projection) return current.projection;
        }
        throw new DOMException('Account Security projection superseded', 'AbortError');
    };
    const request = load().finally(() => {
        retirement.dispose();
        if (current.inFlight === request) current.inFlight = null;
    });
    if (!controller.signal.aborted) current.inFlight = request;
    return request;
}

function signInsFor(scopeKey: string, credentialKey: string | undefined): SignInsState {
    const current = entry?.scopeKey === scopeKey ? entry : openEntry(scopeKey);
    if (!current.signIns || current.signIns.credentialKey !== credentialKey) {
        current.signIns = { credentialKey, snapshot: null, current: false, inFlight: null, handledNoticeIds: new Set(), readers: new Set() };
    }
    return current.signIns;
}

export function observeAccountSignIns(
    scopeKey: string, credentialKey: string | undefined, reader: SignInsReader,
): () => void {
    const signIns = signInsFor(scopeKey, credentialKey);
    const { readers } = signIns;
    readers.add(reader);
    return () => {
        readers.delete(reader);
        // The departed view owns the cancellation signal for any admitted list read.
        if (readers.size === 0) signIns.inFlight = null;
    };
}

export function getAccountSignInsProjection(
    scopeKey: string, credentialKey: string | undefined,
): AccountSignInsProjection | null {
    if (entry?.scopeKey !== scopeKey || entry.signIns?.credentialKey !== credentialKey) return null;
    return entry.signIns?.snapshot ?? null;
}

function homePublishesSignInChanges(scopeKey: string): boolean {
    const features = readKnownServerFeaturesSnapshot({ serverId: serverIdFromScopeKey(scopeKey) });
    return features?.status === 'ready' && readServerEnabledBit(features.features, 'account.signInsChangeFeed') === true;
}

export function refreshAccountSignInsForNotices(
    scopeKey: string, credentialKey: string | undefined, noticeIds: readonly string[], refresh: () => void,
): void {
    const signIns = entry?.scopeKey === scopeKey ? entry.signIns : null;
    if (!signIns?.snapshot || signIns.credentialKey !== credentialKey || signIns.inFlight
        || homePublishesSignInChanges(scopeKey)) return;
    const unseen = noticeIds.filter(id => !signIns.handledNoticeIds.has(id));
    if (unseen.length === 0) return;
    for (const id of unseen) signIns.handledNoticeIds.add(id);
    const listedIds = new Set(signIns.snapshot.rows.map(row => row.id));
    if (unseen.some(id => !listedIds.has(id))) refresh();
}

export function readAccountSignInsProjection(
    scopeKey: string,
    credentialKey: string | undefined,
    read: (includeUpgradeBlockers: boolean) => Promise<AccountSignInsProjection | null>,
    options: Readonly<{ fresh: boolean; includeUpgradeBlockers: boolean; noticeIds: readonly string[] }>,
): Promise<void> {
    const signIns = signInsFor(scopeKey, credentialKey);
    const includeUpgradeBlockers = options.includeUpgradeBlockers
        || [...signIns.readers].some(reader => reader.includeUpgradeBlockers);
    for (const id of options.noticeIds) signIns.handledNoticeIds.add(id);
    if (signIns.inFlight && (!includeUpgradeBlockers || signIns.inFlight.includeUpgradeBlockers)) {
        return signIns.inFlight.promise;
    }
    if (!options.fresh && signIns.current && homePublishesSignInChanges(scopeKey)
        && (!includeUpgradeBlockers || signIns.snapshot?.upgradeBlockingMachineIds !== undefined)) {
        return Promise.resolve();
    }
    signIns.current = false;
    const promise = read(includeUpgradeBlockers).then(snapshot => {
        if (!snapshot || entry?.signIns !== signIns || signIns.inFlight?.promise !== promise) return;
        signIns.inFlight = null;
        signIns.snapshot = {
            rows: retainKeyedRows(signIns.snapshot?.rows ?? [], snapshot.rows, row => row.id),
            legacySignIns: snapshot.legacySignIns,
            upgradeBlockingMachineIds: snapshot.upgradeBlockingMachineIds === undefined ? undefined
                : retainKeyedRows(signIns.snapshot?.upgradeBlockingMachineIds ?? [], snapshot.upgradeBlockingMachineIds, id => id),
        };
        signIns.current = true;
        for (const reader of signIns.readers) reader.changed();
    }).finally(() => {
        if (signIns.inFlight?.promise === promise) signIns.inFlight = null;
    });
    signIns.inFlight = { includeUpgradeBlockers, promise };
    return promise;
}

/** Apply the acknowledged revoke receipt even when the Home predates this change key. */
export function applyAccountSignInRevocation(scopeKey: string, credentialKey: string | undefined, id: string | null): void {
    const signIns = entry?.scopeKey === scopeKey ? entry.signIns : null;
    if (!signIns || signIns.credentialKey !== credentialKey) return;
    // An overlapping read may predate the revoke or already be serving a committed wake.
    // Replace it after the receipt so it cannot restore the row or lose that wake.
    const interruptedRead = signIns.inFlight !== null;
    signIns.inFlight = null;
    const previous = signIns.snapshot;
    if (previous) {
        if (id === null) {
            if (previous.legacySignIns !== 'none') signIns.snapshot = { ...previous, legacySignIns: 'none' };
        } else {
            const rows = previous.rows.filter(row => row.id !== id);
            if (rows.length !== previous.rows.length) signIns.snapshot = { ...previous, rows };
        }
    }
    for (const reader of signIns.readers) {
        if (signIns.snapshot !== previous) reader.changed();
        if (interruptedRead) reader.refresh();
    }
}

/** Test seam: forget every held projection. */
export function resetAccountSecurityProjectionStoreForTests(): void {
    entry?.dispose();
}
