import * as React from 'react';
import { listReadableApprovalProfilesV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import type { ReadableApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { AccountApiTokenApprovalProfileActionInputV1, AccountApiTokenApprovalProfileUpdateV1, AccountApiTokenSummaryV1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { prepareApiTokenApprovalProfileUpdateV1 } from '@happier-dev/protocol/auth/apiTokenGrant';

import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { listCurrentAccountApiTokens, updateCurrentAccountApiToken } from '@/sync/api/account/apiTokens';
import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { classifyAccountStorageReadFailure } from '@/sync/encryption/accountStorageReadFailure';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

type Account = Awaited<ReturnType<typeof captureLazyActionAccountContext>>;
type ConnectionRow = Pick<AccountApiTokenSummaryV1, 'tokenId' | 'parentTokenId' | 'grant'>;

/** Why a key did not take a profile. Offline, changed and failed can be retried; the others need another choice. */
export type ApprovalProfileApplyFailure =
    | 'offline'
    | 'profile_changed'
    | 'profile_unavailable'
    | 'not_owner_exclusive'
    | 'connection_gone'
    | 'failed';
export type ApprovalProfileApplyResult =
    | Readonly<{ ok: true; apiToken: AccountApiTokenSummaryV1 }>
    | Readonly<{ ok: false; reason: ApprovalProfileApplyFailure; outcomeUnknown?: true }>;

/** The last save of one profile, per key. It lives in memory: after a reload each key's stored grant says where it stands. */
export type ApprovalProfileApplyProgress = Readonly<{
    profileId: string;
    running: boolean;
    /** The profile was saved, but the keys it stopped could not be listed, so none was updated. */
    connectionsUnread: boolean;
    connections: Readonly<Record<string, 'updating' | 'updated' | ApprovalProfileApplyFailure>>;
    tokens: Readonly<Record<string, AccountApiTokenSummaryV1>>;
    uncertain: readonly string[];
}>;

export type ApiTokenProfileState =
    | Readonly<{ status: 'none' }>
    | Readonly<{ status: 'applied' | 'updating' | 'out_of_date'; profileId: string }>
    | Readonly<{ status: 'unavailable'; profileId: string; reason: 'deleted' | 'shared' }>;

export type ApprovalProfileConnectionOutcome = ApprovalProfileApplyProgress['connections'][string];

/** The Home's stored grant decides; progress only tells a key this app is updating now from one that was left behind. */
export function readApiTokenProfileStateFromOutcome(
    token: Pick<ConnectionRow, 'tokenId' | 'grant'>,
    outcome: ApprovalProfileConnectionOutcome | undefined,
): ApiTokenProfileState {
    const { approvalProfile, approvalProfileUpdating, approvalProfileUnavailable } = token.grant;
    if (!approvalProfile) return { status: 'none' };
    const { profileId } = approvalProfile;
    const stopped = approvalProfileUpdating || approvalProfileUnavailable;
    if (stopped && outcome === 'updating') return { status: 'updating', profileId };
    if (approvalProfileUnavailable) return { status: 'unavailable', profileId, reason: approvalProfileUnavailable };
    return { status: approvalProfileUpdating ? 'out_of_date' : 'applied', profileId };
}

/** The Home's stored grant decides; progress only tells a key this app is updating now from one that was left behind. */
export function readApiTokenProfileState(token: Pick<ConnectionRow, 'tokenId' | 'grant'>,
    progress?: ApprovalProfileApplyProgress | null): ApiTokenProfileState {
    return readApiTokenProfileStateFromOutcome(token, progress?.connections[token.tokenId]);
}

/** Used by: the keys a profile decides. An embed follows its parent key, so it is not listed on its own. */
export function listApprovalProfileConnections<Token extends ConnectionRow>(tokens: readonly Token[], profileId: string): readonly Token[] {
    return tokens.filter(token => token.parentTokenId === null && token.grant.approvalProfile?.profileId === profileId);
}

type ProgressEntry = {
    progress: ApprovalProfileApplyProgress;
    /** The save still listing its keys. A newer save of the same profile replaces it. */
    listing: symbol | null;
    /** The latest update of each key. An older one that settles later has nothing to say about that key. */
    readonly updates: Map<string, symbol>;
};
const entries = new Map<string, ProgressEntry>();
const listeners = new Set<() => void>();
const listenersByKey = new Map<string, Set<() => void>>();
const noopUnsubscribe = () => {};
const progressKey = (scope: ServerAccountScope, profileId: string) => `${serverAccountScopeKeySuffix(scope)}\u0000${profileId}`;
const notify = (key: string) => {
    const scoped = listenersByKey.get(key);
    if (scoped) for (const listener of [...scoped]) listener();
    for (const listener of [...listeners]) listener();
};
function subscribeKey(key: string | null, listener: () => void): () => void {
    if (!key) return noopUnsubscribe;
    let bucket = listenersByKey.get(key);
    if (!bucket) {
        bucket = new Set();
        listenersByKey.set(key, bucket);
    }
    bucket.add(listener);
    return () => {
        bucket.delete(listener);
        if (bucket.size === 0 && listenersByKey.get(key) === bucket) listenersByKey.delete(key);
    };
}

/** The one record of a profile's updates. A save and any number of Retries write to it at once, each for its own keys. */
function openProgress(account: Account, profileId: string) {
    const scope = account.accountLifetime.scope;
    const key = progressKey(scope, profileId);
    let found = entries.get(key);
    if (!found) {
        const created: ProgressEntry = { progress: { profileId, running: false, connectionsUnread: false, connections: {}, tokens: {}, uncertain: [] }, listing: null, updates: new Map() };
        found = created;
        entries.set(key, created);
        captureServerCredentialAccountScopeLifetime({ kind: 'bound', scope, credentialKey: resolveAuthCredentialsScopeKey(account.credentials) })
            .onRetire(() => { if (entries.get(key) === created && entries.delete(key)) notify(key); });
    }
    const entry = found;
    const publish = (change: Partial<Pick<ApprovalProfileApplyProgress, 'connectionsUnread' | 'connections' | 'tokens' | 'uncertain'>>) => {
        if (entries.get(key) !== entry) return;
        const next = { ...entry.progress, ...change };
        entry.progress = { ...next, running: entry.listing !== null || Object.values(next.connections).includes('updating') };
        notify(key);
    };
    return {
        /** A save starts a new count, and keeps the Retries still under way. */
        startSave() {
            const save = entry.listing = Symbol('save');
            publish({
                connectionsUnread: false,
                connections: Object.fromEntries(Object.entries(entry.progress.connections).filter(([, outcome]) => outcome === 'updating')),
                tokens: Object.fromEntries(Object.entries(entry.progress.tokens).filter(([tokenId]) => entry.updates.has(tokenId))),
                uncertain: [],
            });
            return {
                finish(connectionsUnread: boolean) {
                    if (entry.listing !== save) return;
                    entry.listing = null;
                    publish({ connectionsUnread });
                },
                token: save,
            };
        },
        startUpdates(tokenIds: readonly string[], stopped: readonly AccountApiTokenSummaryV1[] = [], finishSave?: symbol) {
            const update = Symbol('update');
            for (const tokenId of tokenIds) entry.updates.set(tokenId, update);
            const clearedListing = finishSave !== undefined && entry.listing === finishSave;
            if (clearedListing) entry.listing = null;
            publish({
                ...(clearedListing ? { connectionsUnread: false } : {}),
                connections: { ...entry.progress.connections, ...Object.fromEntries(tokenIds.map(tokenId => [tokenId, 'updating' as const])) },
                tokens: { ...entry.progress.tokens, ...Object.fromEntries(stopped.map(token => [token.tokenId, token])) },
                uncertain: entry.progress.uncertain.filter(tokenId => !tokenIds.includes(tokenId)),
            });
            return (tokenId: string, result: ApprovalProfileApplyResult) => {
                if (entry.updates.get(tokenId) !== update) return;
                entry.updates.delete(tokenId);
                publish({
                    connections: { ...entry.progress.connections, [tokenId]: result.ok ? 'updated' : result.reason },
                    ...(result.ok ? { tokens: { ...entry.progress.tokens, [tokenId]: result.apiToken } }
                        : result.reason === 'connection_gone' ? { tokens: Object.fromEntries(Object.entries(entry.progress.tokens).filter(([id]) => id !== tokenId)) }
                            : result.outcomeUnknown ? { uncertain: [...entry.progress.uncertain, tokenId] } : {}),
                });
            };
        },
    };
}

export function readApprovalProfileApplyProgress(scope: ServerAccountScope | null | undefined, profileId: string): ApprovalProfileApplyProgress | null {
    return scope && profileId ? entries.get(progressKey(scope, profileId))?.progress ?? null : null;
}

export function readApprovalProfileConnectionOutcome(
    scope: ServerAccountScope | null | undefined,
    profileId: string,
    tokenId: string,
): ApprovalProfileConnectionOutcome | undefined {
    return scope && profileId ? entries.get(progressKey(scope, profileId))?.progress.connections[tokenId] : undefined;
}

export function subscribeApprovalProfileApplyProgress(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

export function useApprovalProfileApplyProgress(scope: ServerAccountScope | null | undefined, profileId: string): ApprovalProfileApplyProgress | null {
    const key = scope && profileId ? progressKey(scope, profileId) : null;
    const subscribe = React.useCallback((listener: () => void) => subscribeKey(key, listener), [key]);
    const read = () => key ? entries.get(key)?.progress ?? null : null;
    return React.useSyncExternalStore(subscribe, read, read);
}

/** Narrow per-token subscription so settling one connection never redraws unaffected rows on the same profile. */
export function useApprovalProfileConnectionOutcome(
    scope: ServerAccountScope | null | undefined,
    profileId: string,
    tokenId: string,
): ApprovalProfileConnectionOutcome | undefined {
    const key = scope && profileId ? progressKey(scope, profileId) : null;
    const subscribe = React.useCallback((listener: () => void) => subscribeKey(key, listener), [key]);
    const read = () => key ? entries.get(key)?.progress.connections[tokenId] : undefined;
    return React.useSyncExternalStore(subscribe, read, read);
}

function failureReason({ errorCode }: ActionExecuteFailure): ApprovalProfileApplyFailure {
    switch (errorCode) {
        // The write is the same when repeated, so a lost answer needs no separate recovery.
        case 'network_error':
        case 'outcome_unknown': return 'offline';
        case 'approval_profile_changed': return 'profile_changed';
        case 'approval_profile_unavailable': return 'profile_unavailable';
        case 'approval_profile_not_owner_exclusive': return 'not_owner_exclusive';
        case 'api_token_required': return 'connection_gone';
        default: return 'failed';
    }
}

async function prepareConnectionProfile(account: Account, profileId: string,
    kind: AccountApiTokenApprovalProfileUpdateV1['kind'], signal?: AbortSignal) {
    if (profileId === READ_ONLY_APPROVAL_PROFILE_ID) return prepareApiTokenApprovalProfileUpdateV1(kind, profileId);
    const [opened] = await account.readArtifactContents([profileId], { signal, fresh: true });
    if (opened?.status === 'rejected') throw opened.reason;
    const profile = opened?.value ? listReadableApprovalProfilesV1([opened.value])[0] : undefined;
    return prepareApiTokenApprovalProfileUpdateV1(kind, profileId, profile);
}

/** The approved Action uses the same Account key custody and update path as the Settings controls. */
export async function executeUiApiTokenApprovalProfileAction(account: Account, input: AccountApiTokenApprovalProfileActionInputV1,
    kind: AccountApiTokenApprovalProfileUpdateV1['kind'], signal?: AbortSignal) {
    const prepared = await prepareConnectionProfile(account, input.profileId, kind, signal);
    return prepared.ok ? updateCurrentAccountApiToken({ tokenId: input.tokenId, profileUpdate: prepared.update }, { accountContext: account, signal })
        : prepared;
}

async function updateConnection(account: Account, tokenId: string, profileUpdate: AccountApiTokenApprovalProfileUpdateV1,
    signal?: AbortSignal): Promise<ApprovalProfileApplyResult> {
    try {
        const updated = await updateCurrentAccountApiToken({ tokenId, profileUpdate }, { accountContext: account, signal });
        if (!('ok' in updated)) return { ok: true, apiToken: updated.apiToken };
        const reason = failureReason(updated);
        return updated.errorCode === 'outcome_unknown' ? { ok: false, reason, outcomeUnknown: true } : { ok: false, reason };
    } catch { return { ok: false, reason: 'failed' }; }
}

const CONNECTION_UPDATE_CONCURRENCY = 4;

async function runConnectionUpdates(
    tokenIds: readonly string[],
    update: (tokenId: string) => Promise<ApprovalProfileApplyResult>,
    settle: (tokenId: string, result: ApprovalProfileApplyResult) => void,
    signal?: AbortSignal,
    concurrency = CONNECTION_UPDATE_CONCURRENCY,
): Promise<void> {
    if (tokenIds.length === 0) return;
    let nextIndex = 0;
    const workerCount = Math.min(Math.max(1, concurrency), tokenIds.length);
    const worker = async (): Promise<void> => {
        while (nextIndex < tokenIds.length) {
            const tokenId = tokenIds[nextIndex++]!;
            if (signal?.aborted) {
                settle(tokenId, { ok: false, reason: 'failed' });
                continue;
            }
            try {
                settle(tokenId, await update(tokenId));
            } catch {
                settle(tokenId, { ok: false, reason: 'failed' });
            }
        }
    };
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
}

/**
 * After a rules change was saved, give each key the Home stopped the saved rules. One key that fails keeps refusing
 * calls until the person retries it; the others still get the rules.
 */
export async function applySavedApprovalProfileToConnections(account: Account, profile: ReadableApprovalProfileV1, signal?: AbortSignal): Promise<void> {
    const progress = openProgress(account, profile.id);
    const save = progress.startSave();
    const listed = await listCurrentAccountApiTokens({ updatingApprovalProfileId: profile.id }, { accountContext: account, signal }).catch(() => null);
    if (!listed || 'ok' in listed) {
        // An older Home saves the profile without supporting connected keys, so there is nothing to update.
        save.finish(listed?.errorCode !== 'unsupported');
        return;
    }
    const stopped = listed.tokens;
    const tokenIds = stopped.map(token => token.tokenId);
    const settle = progress.startUpdates(tokenIds, stopped, save.token);
    const prepared = prepareApiTokenApprovalProfileUpdateV1('retry', profile.id, profile);
    await applyPreparedProfile(account, tokenIds, prepared, signal, settle);
}

type ApplyResults = Readonly<Record<string, ApprovalProfileApplyResult>>;

/** One Account context and at most one profile read, then one update per key. */
async function applyToConnections(account: Account, tokenIds: readonly string[], profileId: string, retry: boolean,
    signal: AbortSignal | undefined, settle: (tokenId: string, result: ApprovalProfileApplyResult) => void): Promise<void> {
    const prepared = await prepareConnectionProfile(account, profileId, retry ? 'retry' : 'bind', signal);
    await applyPreparedProfile(account, tokenIds, prepared, signal, settle);
}

async function applyPreparedProfile(account: Account, tokenIds: readonly string[],
    prepared: ReturnType<typeof prepareApiTokenApprovalProfileUpdateV1>, signal: AbortSignal | undefined,
    settle: (tokenId: string, result: ApprovalProfileApplyResult) => void): Promise<void> {
    if (!prepared.ok) {
        const reason = failureReason(prepared);
        for (const tokenId of tokenIds) settle(tokenId, { ok: false, reason });
        return;
    }
    await runConnectionUpdates(tokenIds,
        tokenId => updateConnection(account, tokenId, prepared.update, signal), settle, signal);
}

/**
 * Retry (`retry: true`) gives keys the latest rules of the profile they still have. Choose a profile gives them another
 * one. Each key reports its own result; one that fails leaves the others alone.
 */
export async function applyApprovalProfileToApiTokens(input: Readonly<{
    scope: ServerAccountScope; tokenIds: readonly string[]; profileId: string; retry?: boolean; signal?: AbortSignal;
}>): Promise<ApplyResults> {
    const { scope, profileId, signal } = input;
    const tokenIds = [...new Set(input.tokenIds)];
    if (tokenIds.length === 0) return {};
    const results: Record<string, ApprovalProfileApplyResult> = {};
    let account: Account | undefined;
    let progress: ((tokenId: string, result: ApprovalProfileApplyResult) => void) | undefined;
    const settle = (tokenId: string, result: ApprovalProfileApplyResult) => {
        if (results[tokenId]) return;
        results[tokenId] = result;
        progress?.(tokenId, result);
    };
    try {
        account = await captureLazyActionAccountContext(scope.serverId, signal);
        if (account.accountId !== scope.accountId) {
            for (const tokenId of tokenIds) settle(tokenId, { ok: false, reason: 'failed' });
            return results;
        }
        progress = openProgress(account, profileId).startUpdates(tokenIds);
        await applyToConnections(account, tokenIds, profileId, input.retry === true, signal, settle);
    } catch (error) {
        const reason = classifyAccountStorageReadFailure(error, signal) === 'unreachable' ? 'offline' : 'failed';
        for (const tokenId of tokenIds) settle(tokenId, { ok: false, reason });
    } finally { account?.dispose(); }
    return results;
}

/** One key's Retry or choice. */
export async function applyApprovalProfileToApiToken(input: Readonly<{
    scope: ServerAccountScope; tokenId: string; profileId: string; retry?: boolean; signal?: AbortSignal;
}>): Promise<ApprovalProfileApplyResult> {
    const { tokenId, ...rest } = input;
    return (await applyApprovalProfileToApiTokens({ ...rest, tokenIds: [tokenId] }))[tokenId]!;
}
