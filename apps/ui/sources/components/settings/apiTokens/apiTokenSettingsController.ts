import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type { PendingApiKeyPermissionWithdrawal } from '@/sync/ops/connectedAccounts/connectedAccountComputerPermissions';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { releaseCompletedServerRequest } from '@/sync/runtime/orchestration/serverScopedRpc/releaseCompletedServerRequest';
import { EMBED_SESSION_BINDING_REQUIRED_ERROR, AccountApiTokensCreateActionOutputV1AnswerSchema, AccountApiTokensListActionOutputV1Schema, formatAccountApiTokenCredentialV1, AccountApiTokensRevokeActionOutputV1Schema, AccountApiTokensRevokeAllActionOutputV1Schema, AccountApiTokensUpdateActionOutputV1Schema, parseAccountApiTokenBearerV1, type AccountApiTokenSummaryV1, type AccountApiTokensUpdateActionInputV1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { ApiTokenGrantV1Schema, isApiTokenDeploymentVersionAnswerGrantV1, isApiTokenGrantRestrictedV1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { EmbedConfigV1 } from '@happier-dev/protocol/embed';
import { withApiTokenApprovalSettingsV1 } from '@happier-dev/protocol/auth/apiTokenChildStatementV1';
import { issuesApiTokenContentRoot } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { isApiTokenStatementCurrentV2 } from '@happier-dev/protocol/embed/embedSessionRecipientBindingV2';

import {
    captureActiveServerAccountScopeLifetime,
    type ActiveServerAccountScopeLifetime,
} from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { encodeBase64 } from '@/encryption/base64';
import { holdsAccountE2eeMaterial } from '@/auth/storage/tokenStorage';
import { randomUUID } from '@/platform/randomUUID';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { captureServerRequestAuthorityForServerAccountScope, type ServerAccountRequestAuthority } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { isCurrentAccountRemoteAssistantGrantProven, readCurrentAccountApiTokenOwnGrant } from '@/sync/api/account/apiTokens';
import { fetchAccountEncryptionCurrentness, AccountEncryptionCurrentnessReadinessError } from '@/sync/api/account/apiAccountEncryptionMode';
import { prepareApiTokenEncryptionAccess } from '@/sync/ops/account/prepareApiTokenEncryptionAccess';
import { HappyError } from '@/utils/errors/errors';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { DEMO_UNAVAILABLE } from '@/sync/runtime/demoUnavailable';
import type { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import {
    createPrivateLabelClient as createCanonicalPrivateLabelClient,
    createPrivateLabelClientForActionAccountContext,
} from '@/sync/ops/privateLabels/privateLabelClient';
import type { PrivateLabelReadPolicyV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { classifyAccountStorageReadFailure, type AccountStorageReadFailureReason } from '@/sync/encryption/accountStorageReadFailure';

export type ApiTokenExpiryPreset = '30d' | '90d' | '1y' | 'none';

export type ApiTokenSettingsErrorCode =
    | 'account_unavailable'
    | 'account_changed'
    | 'auth_unavailable'
    | 'invalid_request'
    | 'invalid_response'
    | 'label_required'
    | 'network_error'
    | 'not_revoked'
    | 'present_user_required'
    | 'approvals_not_supported'
    | 'approval_rejected'
    | 'approval_canceled'
    | 'action_disabled'
    | 'account-disabled'
    | 'account_disabled'
    | 'unsupported'
    | 'api_token_encryption_not_ready'
    | 'api_token_encryption_stale'
    | typeof EMBED_SESSION_BINDING_REQUIRED_ERROR
    | 'api_token_id_conflict'
    | 'api_token_required'
    | 'credential_authentication_evidence_limit'
    | 'credential_authentication_evidence_unavailable'
    | 'team_authentication_required'
    | 'outcome_unknown'
    | 'grant_incomplete'
    | 'approval_profile_changed'
    | 'approval_profile_unavailable'
    | 'approval_profile_not_owner_exclusive'
    | typeof DEMO_UNAVAILABLE
    | 'unavailable';

export type ApiTokenSettingsExecute = ReturnType<typeof createDefaultActionExecutor>['execute'] & Partial<Readonly<{
    confirmed: ReturnType<typeof createDefaultActionExecutor>['execute'];
}>>;

export type ApiTokenSettingsDestructiveTarget = ActiveServerAccountScopeLifetime;

/**
 * Whether this Account can hold an encrypted token from this device right now:
 * - `unchecked`, `checking`: not known yet;
 * - `plain`: a plain Account; tokens are keyless;
 * - `ready`: an encrypted Account whose keys are usable here;
 * - `unavailable`, `stale`: an encrypted Account whose keys are missing, or out of date, on this
 *   device (restoring the secret key repairs both);
 * - `unreadable`: the check itself failed (retry).
 */
export type ApiTokenEncryptionAvailability = 'unchecked' | 'checking' | 'plain' | 'ready' | 'unavailable' | 'stale' | 'unreadable';

/** A deployment CI token is limited, so it carries no Account key and can't deploy for an encrypted Account. */
export function isEncryptedAccountAvailability(availability: ApiTokenEncryptionAvailability): boolean {
    return availability === 'ready' || availability === 'unavailable' || availability === 'stale';
}

/**
 * A token becomes presentational only after the Account-owned label client opens its reader projection.
 * `label` is empty when that projection cannot be opened here: the row stays listed, unnamed, so the
 * person can still inspect and withdraw it (Home never stores an empty label).
 */
export type ApiTokenSettingsToken = Omit<AccountApiTokenSummaryV1, 'label'> & Readonly<{ label: string }>;

/** Callers provide cleartext only at the UI boundary; this controller seals it before the Action boundary. */
export type ApiTokenSettingsUpdateInput = Omit<AccountApiTokensUpdateActionInputV1, 'label'> & Readonly<{ label?: string }>;

export type ApiTokenSettingsState = Readonly<{
    phase: 'idle' | 'loading' | 'ready' | 'error';
    tokens: readonly ApiTokenSettingsToken[];
    encryptionAvailability: ApiTokenEncryptionAvailability;
    /**
     * A full-access token issued now also receives the current content root (v2), so it can open content saved
     * later. Published with each availability check; absent means only the original content key (v1).
     */
    encryptionIssuesContentRoot?: boolean;
    recoveryTokenId: string | null;
    isRefreshing: boolean;
    listError: ApiTokenSettingsErrorCode | null;
    /** The Account owner's typed reason when no label could be opened here; the rows stay listed, unnamed. */
    labelFailure?: AccountStorageReadFailureReason | null;
    createDraft: Readonly<{
        label: string;
        expiryPreset: ApiTokenExpiryPreset;
        encryptionAccess?: boolean;
        authorizeUnattendedTeamAccess?: boolean;
        /** Absent or `full`: the token gets the full grant (no `grant` is sent). */
        access?: 'full' | 'limited';
        /** The limited grant being chosen; sent only when `access` is `limited`. */
        grant?: ApiTokenGrantV1;
        /** Settings → Embeds: the token is an embed's parent (plan 04 §4.2); sent with its limited grant. */
        embedConfig?: EmbedConfigV1;
    }>;
    createPending: boolean;
    createError: ApiTokenSettingsErrorCode | null;
    reveal: Readonly<{
        token: string;
        apiToken: ApiTokenSettingsToken;
        acknowledged: boolean;
    }> | null;
    operation: 'revoke' | 'revokeAll' | null;
    /** The token targeted by the current revocation or its error. */
    operationTokenId: string | null;
    operationError: ApiTokenSettingsErrorCode | null;
    operationNotice: 'revoked' | 'revokedAll' | null;
    privateCredentialWithdrawals?: Readonly<{
        status: 'ready' | 'unavailable';
        pending: readonly PendingApiKeyPermissionWithdrawal[];
    }>;
    /** An existing token's access being edited (`account.apiTokens.update`). */
    accessEdit: Readonly<{
        tokenId: string;
        grant: ApiTokenGrantV1;
        /**
         * `differs`: the Home applies other rules than the person signed, so saving helps without another change.
         * `unread`: the person's own rules couldn't be read here, so there is nothing to edit from.
         */
        signed?: 'differs' | 'unread';
        /** Reading the person's own rules, or saving. */
        pending: boolean;
        error: ApiTokenSettingsErrorCode | null;
        /** Saving a changed grant revokes this token's children (plan 01 INV-A3). */
        signsOutEmbeddedCredentials: boolean;
    }> | null;
}>;

export type ApiTokenSettingsControllerDependencies = Readonly<{
    execute: ApiTokenSettingsExecute;
    captureActiveAccountScopeLifetime(): ActiveServerAccountScopeLifetime | null;
    now(): number;
}>;

export type ApiTokenSettingsController = Readonly<{
    getState(): ApiTokenSettingsState;
    subscribe(listener: () => void): () => void;
    refresh(options?: Readonly<{ retryPrivateCredentialWithdrawals: true }>): Promise<void>;
    /**
     * Reads the list again after something else changed the tokens. A read already under way may answer from before that
     * change, so it is let finish first. True once the list was read; false leaves the list as it was.
     */
    refreshAfterChange(scope?: ServerAccountScope): Promise<boolean>;
    adoptUpdatedTokens(scope: ServerAccountScope, tokens: readonly AccountApiTokenSummaryV1[]): Promise<boolean>;
    refreshEncryptionAvailability(): Promise<void>;
    setCreateDraft(draft: ApiTokenSettingsState['createDraft']): void;
    resetCreateDraft(): void;
    createToken(input?: Readonly<{ draft: ApiTokenSettingsState['createDraft']; expiresAt: string | null; privateCredential?: QualifiedConnectedAccountRef }>): Promise<void>;
    /** Adopts a human approval's show-once result for its captured Home, without another mint. */
    adoptCreatedToken(input: Readonly<{
        result: unknown;
        tokenId: string;
        target: ActiveServerAccountScopeLifetime;
    }>): Promise<boolean>;
    acknowledgeReveal(): void;
    clearReveal(): void;
    requestRevealDismiss(
        confirm: () => Promise<boolean>,
        reason: 'shared' | 'action',
    ): Promise<boolean>;
    /**
     * The Account and Home a destructive confirmation is about, captured when it opens. Passing it to
     * `revokeToken` or `revokeAllTokens` makes them refuse (`account_changed`)
     * rather than act on whichever Account is active by the time the person confirms.
     */
    captureDestructiveTarget(): ApiTokenSettingsDestructiveTarget | null;
    /** Confirmed dispatch reuses a surface's counted confirmation; Action authorization still runs. */
    revokeToken(tokenId: string, target?: ApiTokenSettingsDestructiveTarget, confirmation?: Readonly<{ confirmed: true }>): Promise<boolean>;
    revokeAllTokens(target?: ApiTokenSettingsDestructiveTarget): Promise<number | null>;
    /** Starts editing a listed token's access from its current grant; false when it is not listed. */
    beginAccessEdit(tokenId: string): boolean;
    setAccessEditGrant(grant: ApiTokenGrantV1): void;
    /** Saves the edited grant; true once the Home stored it. */
    saveAccessEdit(): Promise<boolean>;
    /**
     * Stores exactly this change (label, grant and/or embed configuration) and adopts the returned
     * row; `null` on success, else the error. A grant change revokes the token's children (01).
     */
    updateToken(input: ApiTokenSettingsUpdateInput): Promise<ApiTokenSettingsErrorCode | null>;
    cancelAccessEdit(): void;
    clearOperationFeedback(): void;
    retire(): void;
}>;

const DEFAULT_DRAFT = Object.freeze({ label: '', expiryPreset: '90d' as const });

const INITIAL_STATE: ApiTokenSettingsState = Object.freeze({
    phase: 'idle',
    tokens: [],
    encryptionAvailability: 'unchecked',
    encryptionIssuesContentRoot: false,
    recoveryTokenId: null,
    isRefreshing: false,
    listError: null,
    labelFailure: null,
    createDraft: DEFAULT_DRAFT,
    createPending: false,
    createError: null,
    reveal: null,
    operation: null,
    operationTokenId: null,
    operationError: null,
    operationNotice: null,
    accessEdit: null,
});

const defaultDependencies: ApiTokenSettingsControllerDependencies = Object.freeze({
    execute: createFrontDoorActionExecute(),
    captureActiveAccountScopeLifetime: captureActiveServerAccountScopeLifetime,
    now: () => Date.now(),
});

function normalizeActionErrorCode(errorCode: unknown): ApiTokenSettingsErrorCode {
    const code = typeof errorCode === 'string' ? errorCode.trim() : '';
    switch (code) {
        case 'account_unavailable':
        case 'auth_unavailable':
        case 'invalid_request':
        case 'invalid_response':
        case 'label_required':
        case 'network_error':
        case 'not_revoked':
        case 'present_user_required':
        case 'approvals_not_supported':
        case 'approval_rejected':
        case 'approval_canceled':
        case 'action_disabled':
        case 'account-disabled':
        case 'account_disabled':
        case 'unsupported':
        case 'api_token_encryption_not_ready':
        case 'api_token_encryption_stale':
        case EMBED_SESSION_BINDING_REQUIRED_ERROR:
        case 'api_token_id_conflict':
        case 'api_token_required':
        case 'credential_authentication_evidence_limit':
        case 'credential_authentication_evidence_unavailable':
        case 'team_authentication_required':
        case 'outcome_unknown':
        case 'grant_incomplete':
        case 'approval_profile_changed':
        case 'approval_profile_unavailable':
        case 'approval_profile_not_owner_exclusive':
        case DEMO_UNAVAILABLE:
        case 'unavailable':
            return code;
        case 'unsupported_action':
            return 'unsupported';
        case 'invalid_parameters':
            return 'invalid_request';
        default:
            return 'unavailable';
    }
}

function resolveActionError(result: ActionExecuteResult): ApiTokenSettingsErrorCode {
    if (result.ok) return 'invalid_response';
    return normalizeActionErrorCode(result.errorCode);
}

/** Canonical expiry projection shared by one-time API credential creators. */
export function resolveApiTokenExpiryInstant(preset: ApiTokenExpiryPreset, now: number): string | null {
    if (preset === 'none') return null;
    const durationDays = preset === '30d' ? 30 : preset === '90d' ? 90 : 365;
    return new Date(now + durationDays * 24 * 60 * 60 * 1000).toISOString();
}

/**
 * The last list each Account and Home showed. Reopening a token collection (API tokens or Embeds)
 * starts from it, and a failed refresh keeps it under a freshness line rather than a full-page error
 * (surface states: retained content). Keyed by the scope lifetime, so it is dropped with the Account
 * and never read by another one.
 */
const lastKnownTokensByScope = new WeakMap<ActiveServerAccountScopeLifetime, readonly ApiTokenSettingsToken[]>();

export function createApiTokenSettingsController(
    dependencies: ApiTokenSettingsControllerDependencies = defaultDependencies,
    targetLifetime?: ActiveServerAccountScopeLifetime,
    initialReveal?: Readonly<{ token: string; apiToken: ApiTokenSettingsToken }>,
): ApiTokenSettingsController {
    let state = initialReveal
        ? Object.freeze({ ...INITIAL_STATE, phase: 'ready' as const, reveal: { ...initialReveal, acknowledged: false } })
        : INITIAL_STATE;
    let retired = false;
    let activeRequest: AbortController | null = null;
    let listRead: Promise<boolean> | null = null;
    let reconciliation: Promise<boolean> | null = null;
    // The optional encryption-availability read is not a mutation and must not
    // occupy the mutation slot: holding `activeRequest` made ordinary token
    // creation return silently while it was in flight.
    let availabilityRequest: AbortController | null = null;
    let activeLifetime: ActiveServerAccountScopeLifetime | null = null;
    let retirement: Readonly<{ dispose(): void }> | null = null;
    const listeners = new Set<() => void>();
    let creation: {
        cancelled: boolean;
        dismissed: boolean;
        tokenId: string;
        encrypted: boolean;
        settled: Promise<void>;
        finish: () => void;
    } | null = null;

    const publish = (next: ApiTokenSettingsState): void => {
        if (retired) return;
        state = Object.freeze(next);
        for (const listener of [...listeners]) listener();
    };

    const dropScopeState = (): void => {
        if (creation) {
            creation.cancelled = true;
            creation.finish();
        }
        creation = null;
        activeRequest?.abort();
        activeRequest = null;
        availabilityRequest?.abort();
        availabilityRequest = null;
        retirement?.dispose();
        retirement = null;
        activeLifetime = null;
        listRead = null;
        reconciliation = null;
        if (!retired) publish(INITIAL_STATE);
    };

    const targetRetirement = targetLifetime?.onRetire(dropScopeState);

    const captureLifetime = (): ActiveServerAccountScopeLifetime | null => {
        const lifetime = dependencies.captureActiveAccountScopeLifetime();
        if (!lifetime?.isCurrent() || targetLifetime && (!targetLifetime.isCurrent()
            || !areServerAccountScopesEqual(lifetime.scope, targetLifetime.scope))) {
            dropScopeState();
            return null;
        }
        if (activeLifetime !== lifetime) {
            retirement?.dispose();
            activeLifetime = lifetime;
            retirement = lifetime === targetLifetime ? null : lifetime.onRetire(dropScopeState);
        }
        return lifetime;
    };

    const run = async <T>(params: Readonly<{
        actionId: 'account.apiTokens.list'
            | 'account.apiTokens.create'
            | 'account.apiTokens.revoke'
            | 'account.apiTokens.revokeAll'
            | 'account.apiTokens.update';
        input: unknown;
        parse(result: ActionExecuteResult): T | null;
        target?: ApiTokenSettingsDestructiveTarget;
        confirmed?: true;
    }>): Promise<Readonly<{ value: T | null; error: ApiTokenSettingsErrorCode | 'scope_retired' | null }>> => {
        if (retired) return { value: null, error: 'scope_retired' };
        const lifetime = captureLifetime();
        // A confirmed destructive action runs only for the Account and Home it was confirmed for.
        if (params.target && (lifetime !== params.target || !params.target.isCurrent())) {
            return { value: null, error: 'account_changed' };
        }
        if (!lifetime) return { value: null, error: 'account_unavailable' };
        const controller = new AbortController();
        activeRequest = controller;
        try {
            const execute = params.confirmed ? dependencies.execute.confirmed : dependencies.execute;
            if (!execute) throw new Error('Confirmed Action dispatch unavailable');
            const result = await execute(params.actionId, params.input, {
                surface: 'ui',
                authority: 'present_user',
                actionCaller: { kind: 'host' },
                signal: controller.signal,
            });
            if (retired || activeRequest !== controller || !lifetime.isCurrent()) {
                return { value: null, error: 'scope_retired' };
            }
            const value = params.parse(result);
            return value === null
                ? { value: null, error: resolveActionError(result) }
                : { value, error: null };
        } catch (error) {
            if (controller.signal.aborted || !lifetime.isCurrent()) {
                return { value: null, error: 'scope_retired' };
            }
            return {
                value: null,
                error: normalizeActionErrorCode(error instanceof Error ? error.message : null),
            };
        } finally {
            if (activeRequest === controller) activeRequest = null;
        }
    };

    const privateLabelsFor = (lifetime: ActiveServerAccountScopeLifetime) =>
        createCanonicalPrivateLabelClient(lifetime.scope);

    const withApiKeyPermissions = async <T>(
        lifetime: ActiveServerAccountScopeLifetime,
        use: (broker: NonNullable<ReturnType<typeof import('@/sync/ops/connectedAccounts/connectedAccountBroker').createUiConnectedAccountBroker>>,
            account: Awaited<ReturnType<typeof import('@/sync/ops/actions/actionAccountContext').captureLazyActionAccountContext>>) => Promise<T>,
    ) => {
        const [{ captureLazyActionAccountContext }, { createUiConnectedAccountBroker }] = await Promise.all([
            import('@/sync/ops/actions/actionAccountContext'), import('@/sync/ops/connectedAccounts/connectedAccountBroker'),
        ]);
        if (!lifetime.isCurrent()) return null;
        const account = await captureLazyActionAccountContext(lifetime.scope.serverId, undefined, undefined, lifetime.scope);
        try {
            if (account.credentialAuthorityKind !== 'account' || !lifetime.isCurrent()) return null;
            const broker = createUiConnectedAccountBroker(account);
            return broker ? await use(broker, account) : null;
        } finally {
            account.dispose();
        }
    };

    const publishPrivateCredentialWithdrawals = async (
        lifetime: ActiveServerAccountScopeLifetime,
        attempt: () => Promise<readonly PendingApiKeyPermissionWithdrawal[] | null>,
        revokedIds?: ReadonlySet<string>,
    ) => {
        const pending = await attempt().catch(() => null);
        if (retired || activeLifetime !== lifetime || !lifetime.isCurrent()) return;
        const previous = state.privateCredentialWithdrawals;
        if (pending === null) {
            publish({ ...state, privateCredentialWithdrawals: { status: 'unavailable', pending: previous?.pending ?? [] } });
            return;
        }
        const retained = revokedIds ? previous?.pending.filter(row => !revokedIds.has(row.tokenId)) ?? [] : [];
        const status = revokedIds && previous?.status === 'unavailable' ? 'unavailable' : 'ready';
        publish({ ...state, privateCredentialWithdrawals: { status, pending: [...retained, ...pending] } });
    };

    const withdrawRevokedKeyPermissions = async (
        lifetime: ActiveServerAccountScopeLifetime | undefined, tokenIds: readonly string[],
    ) => {
        if (!lifetime || !tokenIds.length) return;
        await publishPrivateCredentialWithdrawals(lifetime,
            () => withApiKeyPermissions(lifetime, broker => broker.apiKeyPermissions.end(tokenIds)),
            new Set(tokenIds));
    };

    const labelBindingForToken = (tokenId: string) => ({
        entity: 'account_api_token', field: 'label', id: tokenId,
    } as const);

    /** Opens all reader projections before labels enter settings state or presentation. */
    const openApiToken = async (
        lifetime: ActiveServerAccountScopeLifetime,
        labels: ReturnType<typeof createPrivateLabelClientForActionAccountContext>,
        apiToken: AccountApiTokenSummaryV1,
        readPolicy: PrivateLabelReadPolicyV1,
        signal?: AbortSignal,
    ): Promise<ApiTokenSettingsToken | null> => {
        const label = await labels.open({
            binding: labelBindingForToken(apiToken.tokenId), label: apiToken.label, readPolicy, signal,
        });
        return !lifetime.isCurrent() || signal?.aborted ? null : { ...apiToken, label: label ?? '' };
    };

    const openApiTokens = async (
        lifetime: ActiveServerAccountScopeLifetime,
        tokens: readonly AccountApiTokenSummaryV1[],
    ): Promise<Readonly<{ tokens: readonly ApiTokenSettingsToken[]; labelFailure: AccountStorageReadFailureReason | null }> | null> => {
        if (retired || !lifetime.isCurrent()) return null;
        if (tokens.length === 0) return { tokens: [], labelFailure: null };
        const controller = new AbortController();
        activeRequest = controller;
        let account: Awaited<ReturnType<typeof import('@/sync/ops/actions/actionAccountContext').captureLazyActionAccountContext>> | null = null;
        try {
            const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
            account = await captureLazyActionAccountContext(lifetime.scope.serverId, controller.signal);
            if (account.accountId !== lifetime.scope.accountId) return null;
            const contentEncryptionMode = await account.resolveAccountMode(controller.signal);
            account.assertCurrent();
            const readPolicy: PrivateLabelReadPolicyV1 = { kind: 'account-owned', contentEncryptionMode };
            const labels = createPrivateLabelClientForActionAccountContext(account);
            const opened = await Promise.all(tokens.map((token) => openApiToken(lifetime, labels, token, readPolicy, controller.signal)));
            return retired || activeRequest !== controller || !lifetime.isCurrent() || opened.some((token) => token === null)
                ? null
                : { tokens: opened as readonly ApiTokenSettingsToken[], labelFailure: null };
        } catch (error) {
            // Labels cannot be opened here, but the Home listed these rows: keep them, unnamed,
            // and carry the Account owner's typed reason to the list.
            const labelFailure = classifyAccountStorageReadFailure(error, controller.signal);
            return retired || activeRequest !== controller || !lifetime.isCurrent()
                || labelFailure === 'cancelled' || labelFailure === 'scope-retired'
                ? null
                : { tokens: tokens.map((token) => ({ ...token, label: '' })), labelFailure };
        } finally {
            account?.dispose();
            if (activeRequest === controller) activeRequest = null;
        }
    };

    const sealApiTokenLabel = async (
        lifetime: ActiveServerAccountScopeLifetime,
        tokenId: string,
        value: string,
    ) => {
        if (retired || !lifetime.isCurrent()) return null;
        const controller = new AbortController();
        activeRequest = controller;
        try {
            const label = await privateLabelsFor(lifetime).seal({
                owner: { kind: 'account', accountId: lifetime.scope.accountId },
                binding: labelBindingForToken(tokenId), value, signal: controller.signal,
            });
            return retired || activeRequest !== controller || !lifetime.isCurrent() || controller.signal.aborted ? null : label;
        } finally {
            if (activeRequest === controller) activeRequest = null;
        }
    };

    /** The one `account.apiTokens.update` path: every edit seals cleartext locally and adopts an opened row. */
    const executeUpdate = async (input: ApiTokenSettingsUpdateInput): Promise<ApiTokenSettingsErrorCode | 'scope_retired' | null> => {
        if (retired) return 'scope_retired';
        const lifetime = captureLifetime();
        if (!lifetime) return 'account_unavailable';
        const { label: cleartextLabel, ...rest } = input;
        const label = cleartextLabel === undefined ? undefined : await sealApiTokenLabel(lifetime, input.tokenId, cleartextLabel);
        if (cleartextLabel !== undefined && label === null) {
            return lifetime.isCurrent() && !retired ? 'unavailable' : 'scope_retired';
        }
        const result = await run({
            actionId: 'account.apiTokens.update',
            input: label === undefined ? rest : { ...rest, label },
            parse: parseWith(AccountApiTokensUpdateActionOutputV1Schema),
        });
        if (result.error === 'scope_retired' || retired) return 'scope_retired';
        if (!result.value) return result.error ?? 'invalid_response';
        const adopted = await adoptUpdatedTokens(lifetime.scope, [result.value.apiToken]);
        return adopted ? null : lifetime.isCurrent() && !retired ? 'unavailable' : 'scope_retired';
    };
    const adoptUpdatedTokens = async (
        scope: ServerAccountScope,
        summaries: readonly AccountApiTokenSummaryV1[],
    ) => {
        if (retired) return false;
        const lifetime = captureLifetime();
        if (!lifetime || !areServerAccountScopesEqual(scope, lifetime.scope)) return false;
        // A list admitted before the acknowledgement may still hold the previous grant.
        while (listRead && lifetime.isCurrent()) await listRead;
        if (!lifetime.isCurrent() || retired) return false;
        if (summaries.length === 0) return true;
        const opened = await openApiTokens(lifetime, summaries);
        if (opened === null || !lifetime.isCurrent() || retired) return false;
        const fullList = lastKnownTokensByScope.get(lifetime);
        const byId = new Map(opened.tokens.map(row => [row.tokenId, row]));
        const tokens = (fullList ?? state.tokens).map(row => {
            const updated = byId.get(row.tokenId);
            byId.delete(row.tokenId);
            return updated ?? row;
        });
        tokens.push(...byId.values());
        if (fullList) lastKnownTokensByScope.set(lifetime, tokens);
        publish({ ...state, phase: fullList ? 'ready' : state.phase, tokens,
            labelFailure: opened.labelFailure ?? state.labelFailure });
        return true;
    };
    const parseWith = <T>(schema: Readonly<{ safeParse(value: unknown): { success: boolean; data?: T } }>) => (
        result: ActionExecuteResult,
    ): T | null => {
        if (!result.ok) return null;
        const parsed = schema.safeParse(result.result);
        return parsed.success ? parsed.data ?? null : null;
    };

    const readCreatedToken = (result: unknown, tokenId: string) => {
        const parsed = AccountApiTokensCreateActionOutputV1AnswerSchema.safeParse(result);
        return parsed.success && parsed.data.apiToken.tokenId === tokenId
            && parseAccountApiTokenBearerV1(parsed.data.token)?.tokenId === tokenId
            ? parsed.data : null;
    };
    const updateKnownTokens = (update: (tokens: readonly ApiTokenSettingsToken[]) => readonly ApiTokenSettingsToken[]) => {
        const fullList = activeLifetime && lastKnownTokensByScope.get(activeLifetime);
        const tokens = update(fullList ?? state.tokens);
        if (fullList && activeLifetime) lastKnownTokensByScope.set(activeLifetime, tokens);
        return tokens;
    };
    const revealCreatedToken = (value: Readonly<{ token: string; apiToken: ApiTokenSettingsToken }>, token = value.token, createError: ApiTokenSettingsErrorCode | null = null): void => {
        publish({ ...state, phase: 'ready',
            tokens: updateKnownTokens(rows => [value.apiToken, ...rows.filter(row => row.tokenId !== value.apiToken.tokenId)]),
            createPending: false, createError,
            reveal: { token, apiToken: value.apiToken, acknowledged: false },
        });
    };

    type EncryptionContext = Pick<Parameters<typeof prepareApiTokenEncryptionAccess>[0], 'credentials' | 'currentness' | 'serverId' | 'serverUrl' | 'serverIdentityId' | 'accountId'>;
    /** The Home request stays usable until `use` settles. */
    const withEncryptionContext = async <T>(lifetime: ActiveServerAccountScopeLifetime, signal: AbortSignal,
        use: (context: EncryptionContext, request: ServerAccountRequestAuthority['request']) => T | Promise<T>): Promise<T> => {
        const authority = await captureServerRequestAuthorityForServerAccountScope({
            scope: lifetime.scope,
            activeRequest: async () => { throw new Error('account_unavailable'); },
        });
        try {
            if (!lifetime.isCurrent() || signal.aborted) throw new Error('account_unavailable');
            const credentials = authority.context.credentials;
            const serverId = lifetime.scope.serverId;
            const profile = getServerProfileById(serverId);
            if (!credentials || !profile?.serverIdentityId) throw new Error('api_token_encryption_not_ready');
            const currentness = await fetchAccountEncryptionCurrentness(credentials, { request: authority.request, signal });
            if (!lifetime.isCurrent() || signal.aborted) throw new Error('account_unavailable');
            return await use({ credentials, currentness, serverId, serverUrl: profile.serverUrl,
                serverIdentityId: profile.serverIdentityId, accountId: lifetime.scope.accountId }, authority.request);
        } finally {
            await releaseCompletedServerRequest(authority);
        }
    };

    const dismissCreation = (): void => {
        if (!creation) return;
        creation.dismissed = true;
        // Keep the request identity until the shared transport settles: an
        // issued abort is outcome-unknown, while a pre-issue abort is not.
        activeRequest?.abort();
        publish({ ...state, createPending: false, createError: null });
    };

    const clearReveal = (): void => {
        dismissCreation();
        if (!state.reveal && state.createDraft === DEFAULT_DRAFT && state.createError === null) return;
        publish({ ...state, reveal: null, createDraft: DEFAULT_DRAFT, createError: null });
    };

    const publishEncryptionAvailability = (availability: ApiTokenEncryptionAvailability, issuesContentRoot = false): void => {
        const available = availability === 'ready';
        publish({
            ...state,
            encryptionAvailability: availability,
            encryptionIssuesContentRoot: available && issuesContentRoot,
            createDraft: !available && state.createDraft.encryptionAccess === true
                ? { ...state.createDraft, encryptionAccess: false }
                : state.createDraft,
        });
    };

    const readList = async (lifetime: ActiveServerAccountScopeLifetime): Promise<boolean> => {
        if (!lifetime.isCurrent() || retired || activeRequest || creation) return false;
        if (state.phase !== 'ready') {
            const retained = lastKnownTokensByScope.get(lifetime);
            if (retained) publish({ ...state, phase: 'ready', tokens: retained });
        }
        const hadContent = state.phase === 'ready';
        publish({
            ...state,
            phase: hadContent ? 'ready' : 'loading',
            isRefreshing: hadContent,
            listError: null,
        });
        const result = await run({
            actionId: 'account.apiTokens.list',
            input: {},
            parse: parseWith(AccountApiTokensListActionOutputV1Schema),
        });
        if (result.error === 'scope_retired' || retired) return false;
        if (!result.value) {
            publish({
                ...state,
                phase: hadContent ? 'ready' : 'error',
                isRefreshing: false,
                listError: result.error,
            });
            return false;
        }
        // Reconcile the request selector from the authoritative structural
        // list even when another row's private label cannot be opened.
        const recoveryTokenId = state.recoveryTokenId
            && result.value.tokens.some((token) => token.tokenId === state.recoveryTokenId)
            ? state.recoveryTokenId : null;
        const recovered = state.recoveryTokenId !== null && recoveryTokenId === null && state.createError === 'outcome_unknown';
        const opened = await openApiTokens(lifetime, result.value.tokens);
        if (opened === null) {
            if (retired || !lifetime.isCurrent()) return false;
            publish({
                ...state,
                phase: hadContent ? 'ready' : 'error',
                isRefreshing: false,
                listError: 'unavailable',
                recoveryTokenId,
                createError: recovered ? null : state.createError,
            });
            return false;
        }
        lastKnownTokensByScope.set(lifetime, opened.tokens);
        publish({
            ...state,
            phase: 'ready',
            tokens: opened.tokens,
            labelFailure: opened.labelFailure,
            recoveryTokenId,
            createError: recovered ? null : state.createError,
            isRefreshing: false,
            listError: null,
        });
        return true;
    };
    const startListRead = (lifetime: ActiveServerAccountScopeLifetime, retryPrivateCredentialWithdrawals = false): Promise<boolean> => {
        if (listRead) return listRead;
        const read = Promise.resolve().then(async () => {
            if (!retryPrivateCredentialWithdrawals) return readList(lifetime);
            let listed: boolean | undefined;
            await publishPrivateCredentialWithdrawals(lifetime, () => withApiKeyPermissions(lifetime,
                broker => broker.apiKeyPermissions.retry(async () => {
                    listed = await readList(lifetime);
                    if (!listed) throw new Error('api_token_list_unavailable');
                    return new Set(state.tokens.map(row => row.tokenId));
                })));
            return listed ?? readList(lifetime);
        }).finally(() => {
            if (listRead === read) listRead = null;
        });
        listRead = read;
        return read;
    };

    const controller: ApiTokenSettingsController = {
        getState: () => state,
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        async refresh(options) {
            if (retired) return;
            const lifetime = captureLifetime();
            if (!lifetime) return;
            if (options?.retryPrivateCredentialWithdrawals) await listRead;
            if (!retired && lifetime.isCurrent()) await startListRead(lifetime, options?.retryPrivateCredentialWithdrawals);
        },
        async refreshAfterChange(scope) {
            if (retired) return false;
            const lifetime = captureLifetime();
            if (!lifetime || scope && !areServerAccountScopesEqual(scope, lifetime.scope)) return false;
            if (reconciliation) return reconciliation;
            const read = Promise.resolve(listRead).then(async () => {
                // Home changes received during creation share one read after the attempt releases the list.
                while (creation && lifetime.isCurrent() && !retired) await creation.settled;
                // A change from here on may be missing in this answer, so it asks for a read of its own.
                if (reconciliation === read) reconciliation = null;
                return lifetime.isCurrent() && !retired && startListRead(lifetime);
            });
            reconciliation = read;
            return read;
        },
        adoptUpdatedTokens,
        async refreshEncryptionAvailability() {
            if (retired || creation) return;
            const lifetime = captureLifetime();
            if (!lifetime) return;
            // Availability is a live Home/Account/content-key fact. Do not keep
            // offering a previously verified capability while it is rechecked.
            if (state.encryptionAvailability !== 'checking') publish({ ...state, encryptionAvailability: 'checking' });
            const pending = new AbortController();
            availabilityRequest?.abort();
            availabilityRequest = pending;
            try {
                const context = await withEncryptionContext(lifetime, pending.signal, value => value);
                if (lifetime.isCurrent() && !pending.signal.aborted) {
                    const { currentness, credentials } = context;
                    publishEncryptionAvailability(currentness.mode !== 'e2ee'
                        ? 'plain'
                        : currentness.recipientEnvelopeReadiness?.status === 'available'
                            && holdsAccountE2eeMaterial(credentials)
                            ? 'ready'
                            : 'unavailable',
                    currentness.mode === 'e2ee' && issuesApiTokenContentRoot({ currentness }));
                }
            } catch (error) {
                // Optional encrypted creation stays hidden; ordinary creation remains usable.
                if (lifetime.isCurrent() && !pending.signal.aborted) {
                    publishEncryptionAvailability(error instanceof AccountEncryptionCurrentnessReadinessError
                        ? 'unavailable'
                        : 'unreadable');
                }
            } finally {
                if (availabilityRequest === pending) availabilityRequest = null;
            }
        },
        setCreateDraft(draft) {
            publish({ ...state, createDraft: { ...draft }, createError: null });
        },
        resetCreateDraft() {
            publish({ ...state, createDraft: DEFAULT_DRAFT, createError: null,
                operationError: state.operationError === 'team_authentication_required' ? null : state.operationError });
        },
        async createToken(input) {
            if (retired || activeRequest || creation || state.recoveryTokenId) return;
            const draft = input?.draft ?? state.createDraft;
            const label = draft.label.trim();
            if (!label) { publish({ ...state, createError: 'label_required' }); return; }
            // A limited token sends exactly the grant chosen, and only one the protocol accepts.
            const grant = draft.access === 'limited' ? draft.grant ?? null : null;
            if (draft.access === 'limited' && (!grant || !ApiTokenGrantV1Schema.safeParse(grant).success)) {
                publish({ ...state, createError: 'grant_incomplete' });
                return;
            }
            const lifetime = captureLifetime();
            if (!lifetime) { publish({ ...state, createError: 'account_unavailable' }); return; }
            // The selector is captured before every attempt, ordinary or
            // encrypted, so a lost response can be reconciled against the same
            // Account's list without adopting a server-returned row.
            const limited = grant !== null && isApiTokenGrantRestrictedV1(grant) && draft.embedConfig === undefined ? grant : null;
            const stated = grant && draft.embedConfig ? withApiTokenApprovalSettingsV1(grant) : limited;
            const expiresAt = input ? input.expiresAt : resolveApiTokenExpiryInstant(draft.expiryPreset, dependencies.now());
            let finish!: () => void;
            const settled = new Promise<void>(resolve => { finish = resolve; });
            const attempt = {
                settled,
                finish,
                cancelled: false,
                dismissed: false,
                tokenId: randomUUID(),
                // Full access carries the Account's key when chosen. An Embed or limited token gets a key of its own.
                encrypted: (grant === null || !isApiTokenDeploymentVersionAnswerGrantV1(grant))
                    && (limited ? state.encryptionAvailability === 'ready' : draft.encryptionAccess === true),
            };
            creation = attempt;
            // A mutation is admitted: the optional availability read no longer
            // has a consumer and must not publish over the attempt.
            availabilityRequest?.abort();
            availabilityRequest = null;
            publish({ ...state, createPending: true, createError: null,
                operationError: state.operationError === 'team_authentication_required' ? null : state.operationError });
            let plainWrappingSecret: Uint8Array | undefined;
            let prepared: (Awaited<ReturnType<typeof prepareApiTokenEncryptionAccess>>
                & Readonly<{ account: Pick<EncryptionContext, 'serverIdentityId' | 'accountId'> }>) | null = null;
            try {
                const sealedLabel = await sealApiTokenLabel(lifetime, attempt.tokenId, label);
                if (attempt.cancelled || attempt.dismissed || retired || !lifetime.isCurrent()) return;
                if (sealedLabel === null) {
                    publish({ ...state, createPending: false, createError: 'unavailable', recoveryTokenId: null });
                    return;
                }
                if (attempt.encrypted) {
                    const pending = new AbortController();
                    activeRequest = pending;
                    prepared = await withEncryptionContext(lifetime, pending.signal, async (context, request) => ({
                        account: { serverIdentityId: context.serverIdentityId, accountId: context.accountId },
                        ...await prepareApiTokenEncryptionAccess({ ...context, tokenId: attempt.tokenId,
                            ...(stated ? { limited: { grant: stated, expiresAt, request } } : {}), signal: pending.signal }),
                    }));
                    if (activeRequest === pending) activeRequest = null;
                }
                if (attempt.cancelled || attempt.dismissed || retired || !lifetime.isCurrent()) return;
                const result = await run({
                    actionId: 'account.apiTokens.create',
                    input: { tokenId: attempt.tokenId, label: sealedLabel,
                        expiresAt,
                        ...(draft.authorizeUnattendedTeamAccess === true
                            ? { authorizeUnattendedTeamAccess: true }
                            : {}),
                        ...(prepared ? { encryption: { access: prepared.encryptionAccess } } : {}),
                        ...(grant ? { grant } : {}),
                        ...(grant && draft.embedConfig ? { embedConfig: draft.embedConfig } : {}) },
                    parse: parseWith(AccountApiTokensCreateActionOutputV1AnswerSchema),
                });
                if (attempt.cancelled || result.error === 'scope_retired' || retired || !lifetime.isCurrent()) return;
                if (attempt.dismissed && result.value) {
                    publish({
                        ...state,
                        createPending: false,
                        createError: 'outcome_unknown',
                        recoveryTokenId: attempt.tokenId,
                        reveal: null,
                    });
                    return;
                }
                if (!result.value) {
                    publish({ ...state, createPending: false,
                        createError: result.error,
                        operationError: result.error === 'team_authentication_required' ? result.error : state.operationError,
                        recoveryTokenId: result.error === 'outcome_unknown' ? attempt.tokenId : null });
                    return;
                }
                // The response schema only proves the bearer and summary agree
                // with each other; disclosure additionally requires both to be
                // this attempt's selector.
                const created = readCreatedToken(result.value, attempt.tokenId);
                if (!created) {
                    publish({ ...state, createPending: false, createError: 'invalid_response', recoveryTokenId: attempt.tokenId });
                    return;
                }
                const opened = await openApiTokens(lifetime, [created.apiToken]);
                if (opened === null) {
                    publish({ ...state, createPending: false, createError: 'outcome_unknown', recoveryTokenId: attempt.tokenId });
                    return;
                }
                const selected = input?.privateCredential;
                const privateCredential: { value?: Readonly<{ serverIdentityId: string; accountId: string; wrappingSecret: string }> } = {};
                let permissionError: ApiTokenSettingsErrorCode | null = null;
                if (selected) {
                    const wrappingSecret = prepared?.wrappingSecret ?? (plainWrappingSecret = getRandomBytes(32));
                    try {
                        const enrolled = await withApiKeyPermissions(lifetime, async (broker, account) => {
                            if (!account.serverIdentityId) return false;
                            privateCredential.value = { serverIdentityId: account.serverIdentityId, accountId: account.accountId,
                                wrappingSecret: encodeBase64(wrappingSecret, 'base64url') };
                            await broker.apiKeyPermissions.allow({ ref: selected, tokenId: attempt.tokenId, name: label, wrappingSecret });
                            return true;
                        });
                        if (!enrolled) permissionError = 'present_user_required';
                    } catch (error) {
                        if (!lifetime.isCurrent() || retired) return;
                        permissionError = normalizeActionErrorCode(error instanceof Error ? error.message : null);
                    }
                    if (!lifetime.isCurrent() || attempt.dismissed || retired) return;
                }
                const token = prepared ? formatAccountApiTokenCredentialV1({
                    bearer: created.token, wrappingSecret: encodeBase64(prepared.wrappingSecret, 'base64url'),
                    ...prepared.account, contentPublicKey: prepared.encryptionAccess.contentPublicKey,
                    ...(prepared.encryptionAccess.v === 2 ? { accountXWingPublicKey: prepared.encryptionAccess.accountXWingPublicKey } : {}),
                    ...(prepared.permissionKeyHash ? { permissionKeyHash: prepared.permissionKeyHash } : {}),
                }) : privateCredential.value ? formatAccountApiTokenCredentialV1({ ...privateCredential.value, bearer: created.token }) : created.token;
                revealCreatedToken({ token: created.token, apiToken: opened.tokens[0]! }, token, permissionError);
            } catch (error) {
                if (attempt.cancelled || retired || !lifetime.isCurrent()) return;
                if (attempt.dismissed) {
                    publish({ ...state, createPending: false, createError: null, recoveryTokenId: null, reveal: null });
                    return;
                }
                const code = error instanceof AccountEncryptionCurrentnessReadinessError ? 'api_token_encryption_not_ready'
                    : error instanceof HappyError && (error.status === 404 || error.status === 405) ? 'unsupported'
                    : normalizeActionErrorCode(error instanceof Error ? error.message : null);
                publish({ ...state, createPending: false,
                    createError: code,
                    // A refused encrypted attempt says why this device cannot hold the key, until rechecked.
                    ...(code === 'api_token_encryption_stale' ? { encryptionAvailability: 'stale' as const }
                        : code === 'api_token_encryption_not_ready' ? {
                            encryptionAvailability: error instanceof AccountEncryptionCurrentnessReadinessError ? 'unavailable' as const : 'unreadable' as const,
                        } : {}),
                    recoveryTokenId: null });
            } finally {
                prepared?.wrappingSecret.fill(0);
                plainWrappingSecret?.fill(0);
                if (creation === attempt) { creation = null; activeRequest = null; }
                attempt.finish();
                if (!retired && lifetime.isCurrent() && state.recoveryTokenId) await controller.refresh();
            }
        },
        async adoptCreatedToken({ result, tokenId, target }) {
            if (retired || activeRequest || creation || state.reveal || !target.isCurrent()) return false;
            // The caller captured this exact lifetime before deciding. Never
            // adopt into a different active Account after that decision settles.
            if (captureLifetime() !== target || !target.isCurrent()) return false;
            const created = readCreatedToken(result, tokenId);
            if (!created) return false;
            // Approval results contain the raw bearer only. A requester-owned
            // encryption wrapping secret is not reconstructed on the deciding device.
            const opened = await openApiTokens(target, [created.apiToken]);
            if (opened === null || retired || !target.isCurrent()) return false;
            revealCreatedToken({ token: created.token, apiToken: opened.tokens[0]! });
            return true;
        },
        acknowledgeReveal() {
            if (!state.reveal) return;
            publish({ ...state, reveal: { ...state.reveal, acknowledged: true } });
        },
        clearReveal,
        async requestRevealDismiss(confirm) {
            if (state.createPending) { dismissCreation(); return true; }
            if (state.reveal && !state.reveal.acknowledged && !(await confirm())) return false;
            clearReveal();
            return true;
        },
        captureDestructiveTarget() {
            return retired ? null : captureLifetime();
        },
        async revokeToken(tokenId, target, confirmation) {
            if (retired || activeRequest) return false;
            target ??= captureLifetime() ?? undefined;
            publish({ ...state, operation: 'revoke', operationTokenId: tokenId, operationError: null, operationNotice: null });
            const result = await run({
                actionId: 'account.apiTokens.revoke',
                input: { tokenId },
                target,
                confirmed: confirmation?.confirmed,
                parse: parseWith(AccountApiTokensRevokeActionOutputV1Schema),
            });
            if (result.error === 'scope_retired' || retired) return false;
            if (!result.value?.revoked) {
                publish({ ...state, operation: null, operationTokenId: tokenId, operationError: result.error ?? 'not_revoked' });
                return false;
            }
            publish({
                ...state,
                tokens: updateKnownTokens(rows => rows.filter(token => token.tokenId !== tokenId)),
                operation: null,
                operationTokenId: null,
                operationError: null,
                operationNotice: 'revoked',
                ...(state.recoveryTokenId === tokenId ? { recoveryTokenId: null, createError: state.createError === 'outcome_unknown' ? null : state.createError } : {}),
            });
            await withdrawRevokedKeyPermissions(target, [tokenId]);
            return true;
        },
        async revokeAllTokens(target) {
            if (retired || activeRequest) return null;
            target ??= captureLifetime() ?? undefined;
            publish({ ...state, operation: 'revokeAll', operationTokenId: null, operationError: null, operationNotice: null });
            const result = await run({
                actionId: 'account.apiTokens.revokeAll',
                input: {},
                target,
                parse: parseWith(AccountApiTokensRevokeAllActionOutputV1Schema),
            });
            if (result.error === 'scope_retired' || retired) return null;
            if (!result.value) {
                publish({ ...state, operation: null, operationError: result.error });
                return null;
            }
            publish({
                ...state,
                tokens: updateKnownTokens(() => []),
                operation: null,
                operationError: null,
                operationNotice: 'revokedAll',
                ...(state.recoveryTokenId ? { recoveryTokenId: null, createError: state.createError === 'outcome_unknown' ? null : state.createError } : {}),
            });
            await withdrawRevokedKeyPermissions(target, result.value.revokedTokenIds ?? []);
            return result.value.revokedCount;
        },
        beginAccessEdit(tokenId) {
            if (retired) return false;
            const token = state.tokens.find((row) => row.tokenId === tokenId);
            if (!token) return false;
            const lifetime = captureLifetime();
            const statement = token.embedConfig === null ? token.embedSessionRecipient?.binding : undefined;
            const edit = { tokenId, grant: token.grant, pending: statement !== undefined || Boolean(token.grant.oauth && lifetime), error: null,
                signsOutEmbeddedCredentials: token.activeChildCount > 0 } as const;
            publish({ ...state, accessEdit: edit });
            // A limited token on an encrypted Account is edited from what the person signed, not from the Home's row.
            if (statement !== undefined) {
                fireAndForget(readCurrentAccountApiTokenOwnGrant(token, lifetime ? { lifetime } : undefined).then(own => {
                    if (retired || state.accessEdit !== edit) return;
                    publish({ ...state, accessEdit: { ...edit, pending: false, ...(own ? { grant: own } : {}),
                        ...(own && !isApiTokenStatementCurrentV2(token) ? { signed: 'differs' as const } : {}) } });
                }, () => {
                    if (retired || state.accessEdit !== edit) return;
                    publish({ ...state, accessEdit: { ...edit, pending: false, signed: 'unread', error: EMBED_SESSION_BINDING_REQUIRED_ERROR } });
                }), { tag: 'read the signed rules of an API token' });
            } else if (token.grant.oauth && lifetime) {
                fireAndForget(isCurrentAccountRemoteAssistantGrantProven(token, { lifetime }).then(proven => {
                    if (retired || state.accessEdit !== edit) return;
                    publish({ ...state, accessEdit: { ...edit, pending: false, ...(proven ? {} : { signed: 'differs' as const }) } });
                }, () => {
                    if (retired || state.accessEdit !== edit) return;
                    publish({ ...state, accessEdit: { ...edit, pending: false, signed: 'unread', error: 'api_token_encryption_not_ready' } });
                }), { tag: 'read the signed rules of an assistant connection' });
            }
            return true;
        },
        setAccessEditGrant(grant) {
            if (!state.accessEdit || state.accessEdit.pending || state.accessEdit.signed === 'unread') return;
            publish({ ...state, accessEdit: { ...state.accessEdit, grant, error: null } });
        },
        async saveAccessEdit() {
            const edit = state.accessEdit;
            if (retired || !edit || edit.pending || edit.signed === 'unread' || activeRequest) return false;
            if (!ApiTokenGrantV1Schema.safeParse(edit.grant).success) {
                publish({ ...state, accessEdit: { ...edit, error: 'grant_incomplete' } });
                return false;
            }
            publish({ ...state, accessEdit: { ...edit, pending: true, error: null } });
            const result = await executeUpdate({ tokenId: edit.tokenId, grant: edit.grant });
            if (result === 'scope_retired') return false;
            const current = state.accessEdit;
            if (result !== null) {
                if (current?.tokenId === edit.tokenId) {
                    publish({ ...state, accessEdit: { ...current, pending: false, error: result } });
                }
                return false;
            }
            publish({ ...state, accessEdit: current?.tokenId === edit.tokenId ? null : current });
            return true;
        },
        async updateToken(input) {
            const result = await executeUpdate(input);
            return result === 'scope_retired' ? 'account_changed' : result;
        },
        cancelAccessEdit() {
            if (!state.accessEdit) return;
            publish({ ...state, accessEdit: null });
        },
        clearOperationFeedback() {
            publish({ ...state, operationTokenId: state.operation ? state.operationTokenId : null, operationError: null, operationNotice: null });
        },
        retire() {
            if (retired) return;
            targetRetirement?.dispose();
            if (creation) {
                creation.cancelled = true;
                creation.finish();
            }
            creation = null;
            activeRequest?.abort();
            activeRequest = null;
            availabilityRequest?.abort();
            availabilityRequest = null;
            retirement?.dispose();
            retirement = null;
            activeLifetime = null;
            state = INITIAL_STATE;
            retired = true;
            listeners.clear();
        },
    };
    return Object.freeze(controller);
}
