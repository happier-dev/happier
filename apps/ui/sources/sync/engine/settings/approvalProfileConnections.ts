import * as React from 'react';
import { listReadableApprovalProfilesV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import type { ReadableApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { AccountApiTokenApprovalProfileActionInputV1, AccountApiTokenApprovalProfileUpdateV1, AccountApiTokenSummaryV1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { prepareApiTokenApprovalProfileUpdateV1, readApiTokenGrantAvailabilityV1 } from '@happier-dev/protocol/auth/apiTokenGrant';

import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { API_TOKEN_RETRY_NEEDS_ACCESS_SAVE, reapplyCurrentAccountApiTokensProfile, updateCurrentAccountApiToken } from '@/sync/api/account/apiTokens';
import { captureActiveServerAccountScopeLifetime, type ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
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
    | 'connection_proof_required'
    | 'failed';
export type ApprovalProfileApplyResult =
    | Readonly<{ ok: true; apiToken: AccountApiTokenSummaryV1 }>
    | Readonly<{ ok: false; reason: ApprovalProfileApplyFailure; outcomeUnknown?: true }>;

/** The last update of one profile's keys. It lives in memory: after a reload each key's stored grant says where it stands. */
export type ApprovalProfileApplyProgress = Readonly<{
    running: boolean;
    /** Keys the finished update reached. The Home updates all of them or, with a `failure`, none. */
    updatedCount: number;
    failure: ApprovalProfileApplyFailure | null;
}>;

export type ApiTokenProfileState =
    | Readonly<{ status: 'none' }>
    | Readonly<{ status: 'applied' | 'updating'; profileId: string }>
    /** Stopped: the Home couldn't tell what the change removed, so the key does nothing until it's updated. */
    | Readonly<{ status: 'out_of_date'; profileId: string; stopped: boolean }>
    | Readonly<{ status: 'unavailable'; profileId: string; reason: 'deleted' | 'shared' }>;

/** The Home's stored grant decides; progress only tells a key being updated now from one that was left behind. */
export function readApiTokenProfileState(token: Pick<ConnectionRow, 'grant'>, progress?: ApprovalProfileApplyProgress | null): ApiTokenProfileState {
    const { approvalProfile, approvalProfileUpdating, approvalProfileUnavailable } = token.grant;
    if (!approvalProfile) return { status: 'none' };
    const { profileId } = approvalProfile;
    if (approvalProfileUnavailable) return { status: 'unavailable', profileId, reason: approvalProfileUnavailable };
    if (!approvalProfileUpdating) return { status: 'applied', profileId };
    if (progress?.running) return { status: 'updating', profileId };
    return { status: 'out_of_date', profileId, stopped: readApiTokenGrantAvailabilityV1(token.grant) !== undefined };
}

/** Used by: the keys a profile decides. An embed follows its parent key, so it is not listed on its own. */
export function listApprovalProfileConnections<Token extends ConnectionRow>(tokens: readonly Token[], profileId: string): readonly Token[] {
    return tokens.filter(token => token.parentTokenId === null && token.grant.approvalProfile?.profileId === profileId);
}

type ProgressEntry = { progress: ApprovalProfileApplyProgress };
const entries = new Map<string, ProgressEntry>();
const listeners = new Set<() => void>();
const progressKey = (scope: ServerAccountScope, profileId: string) => `${serverAccountScopeKeySuffix(scope)}\u0000${profileId}`;
const notify = () => { for (const listener of [...listeners]) listener(); };

/** Starts one update of a profile's keys and returns how to finish it. A newer save or Retry replaces it. */
function startRun(lifetime: Pick<ActiveServerAccountScopeLifetime, 'scope' | 'onRetire'>, profileId: string) {
    const key = progressKey(lifetime.scope, profileId);
    const entry: ProgressEntry = { progress: { running: true, updatedCount: 0, failure: null } };
    entries.set(key, entry);
    lifetime.onRetire(() => { if (entries.get(key) === entry && entries.delete(key)) notify(); });
    notify();
    return (result: Readonly<{ updatedCount?: number; failure?: ApprovalProfileApplyFailure }>) => {
        if (entries.get(key) !== entry) return;
        entry.progress = { running: false, updatedCount: result.updatedCount ?? 0, failure: result.failure ?? null };
        notify();
    };
}

export function useApprovalProfileApplyProgress(scope: ServerAccountScope | null | undefined, profileId: string): ApprovalProfileApplyProgress | null {
    const read = () => scope && profileId ? entries.get(progressKey(scope, profileId))?.progress ?? null : null;
    return React.useSyncExternalStore(subscribeProgress, read, read);
}

function subscribeProgress(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

function failureReason({ errorCode, details }: ActionExecuteFailure): ApprovalProfileApplyFailure {
    switch (errorCode) {
        // The write is the same when repeated, so a lost answer needs no separate recovery.
        case 'network_error':
        case 'outcome_unknown': return 'offline';
        case 'approval_profile_changed': return 'profile_changed';
        case 'approval_profile_unavailable': return 'profile_unavailable';
        case 'approval_profile_not_owner_exclusive': return 'not_owner_exclusive';
        case 'api_token_required': return 'connection_gone';
        case 'credential_scope_denied':
            return details && typeof details === 'object' && 'reason' in details && details.reason === API_TOKEN_RETRY_NEEDS_ACCESS_SAVE
                ? 'connection_proof_required' : 'failed';
        default: return 'failed';
    }
}

export async function prepareConnectionProfile(account: Pick<Account, 'readArtifactContents'>, profileId: string,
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

async function runProfileUpdate(account: Account, prepared: ReturnType<typeof prepareApiTokenApprovalProfileUpdateV1>,
    finish: ReturnType<typeof startRun>, signal?: AbortSignal): Promise<void> {
    if (!prepared.ok) return finish({ failure: failureReason(prepared) });
    const updated = await reapplyCurrentAccountApiTokensProfile({ profileUpdate: { ...prepared.update, kind: 'retry' } }, { accountContext: account, signal });
    if (!('ok' in updated)) return finish({ updatedCount: updated.updatedCount,
        ...(updated.notUpdatedCount > 0 ? { failure: 'failed' } : {}) });
    // An older Home has no such update; each key's stored grant still says where it stands.
    finish(updated.errorCode === 'unsupported' ? {} : { failure: failureReason(updated) });
}

/** After a rules change was saved, give every key that waits for them the saved rules. Until then they keep what the change didn't remove. */
export async function applySavedApprovalProfileToConnections(account: Account, profile: ReadableApprovalProfileV1, signal?: AbortSignal): Promise<void> {
    const finish = startRun(captureServerCredentialAccountScopeLifetime({ kind: 'bound', scope: account.accountLifetime.scope,
        credentialKey: resolveAuthCredentialsScopeKey(account.credentials) }), profile.id);
    try { await runProfileUpdate(account, prepareApiTokenApprovalProfileUpdateV1('retry', profile.id, profile), finish, signal); }
    catch { finish({ failure: 'failed' }); }
}

const readFailure = (error: unknown, signal?: AbortSignal): ApprovalProfileApplyFailure =>
    classifyAccountStorageReadFailure(error, signal) === 'unreachable' ? 'offline' : 'failed';

/** Retry for every key still waiting on this profile, with its latest rules. */
export async function retryApprovalProfileConnections(scope: ServerAccountScope, profileId: string): Promise<void> {
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime || !areServerAccountScopesEqual(lifetime.scope, scope)) return;
    const finish = startRun(lifetime, profileId);
    let account: Account | undefined;
    try {
        account = await captureLazyActionAccountContext(scope.serverId);
        if (account.accountId !== scope.accountId) return finish({ failure: 'failed' });
        await runProfileUpdate(account, await prepareConnectionProfile(account, profileId, 'retry'), finish);
    } catch (error) { finish({ failure: readFailure(error) }); }
    finally { account?.dispose(); }
}

/** One key's Retry (`retry: true`, the profile it still has) or another choice. */
export async function applyApprovalProfileToApiToken(input: Readonly<{
    scope: ServerAccountScope; tokenId: string; profileId: string; retry?: boolean;
}>): Promise<ApprovalProfileApplyResult> {
    const { scope, tokenId, profileId } = input;
    let account: Account | undefined;
    try {
        account = await captureLazyActionAccountContext(scope.serverId);
        if (account.accountId !== scope.accountId) return { ok: false, reason: 'failed' };
        const updated = await executeUiApiTokenApprovalProfileAction(account, { tokenId, profileId }, input.retry ? 'retry' : 'bind');
        if (!('ok' in updated)) return { ok: true, apiToken: updated.apiToken };
        const reason = failureReason(updated);
        return updated.errorCode === 'outcome_unknown' ? { ok: false, reason, outcomeUnknown: true } : { ok: false, reason };
    } catch (error) {
        return { ok: false, reason: readFailure(error) };
    } finally { account?.dispose(); }
}
