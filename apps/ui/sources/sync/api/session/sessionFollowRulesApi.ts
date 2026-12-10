import {
    SESSION_FOLLOW_RULES_ROUTE_V1,
    ListSessionFollowRulesResponseV1Schema,
} from '@happier-dev/protocol/sessions/follow/sessionFollowRuleV1';
import { openSessionFollowRuleContentV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleContentCodecV1';
import type { OpenedSessionFollowRuleV1 } from '@happier-dev/protocol/sessions/follow/actions';
import type { AccountScopedCryptoMaterial } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { classifyAccountStorageReadFailure, resolveAccountStorageOpeningMaterial } from '@/sync/encryption/accountStorageContext';
import { isEmbedWindowContext } from '@/embed/isEmbedWindowContext';
import { SESSION_FOLLOW_HTTP_PATHS_V1, SessionAutoFollowPreferencesResponseSchema } from '@happier-dev/protocol/sessions/follow/api';
import type { SessionAutoFollowPreferencesV1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { areServerProfileIdentifiersEquivalent, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { createScopedResolutionSingleFlight } from '@/sync/runtime/orchestration/serverScopedRpc/scopedResolutionSingleFlight';
import { readHomeAccountReadRevision } from '@/sync/runtime/orchestration/homeAccountChange';

const followRulesReads = createScopedResolutionSingleFlight<SessionFollowRulesReadResult>();
const followRuleCensusReads = createScopedResolutionSingleFlight<readonly OpenedSessionFollowRule[]>();

export type OpenedSessionFollowRule = OpenedSessionFollowRuleV1;
export type SessionFollowRulesSnapshot = Readonly<{ status: 'ready'; accountId?: string; rules: readonly OpenedSessionFollowRule[];
    defaultPreferences?: SessionAutoFollowPreferencesV1 }>
    | Readonly<{ status: 'unavailable'; reason: string }>;

/** One screen's acquired private census; provenance is checked before reuse. */
export type AcquiredSessionFollowRulesSnapshot = Readonly<{
    status: 'ready';
    serverId: string;
    accountId: string;
    mode: 'plain' | 'e2ee';
    credentialScopeKey: string;
    rules: readonly OpenedSessionFollowRule[];
    defaultPreferences?: SessionAutoFollowPreferencesV1;
}>;
export type SessionFollowRulesReadResult = AcquiredSessionFollowRulesSnapshot
    | Extract<SessionFollowRulesSnapshot, { status: 'unavailable' }>;
export type SessionFollowReadInputs = Readonly<{ rules: SessionFollowRulesReadResult }>;

/** Reuse admitted content only within its exact Home, Account, credential and mode. */
export function assertSessionFollowRulesScope(snapshot: SessionFollowRulesReadResult, current: Readonly<{
    serverId: string; accountId: string; mode: 'plain' | 'e2ee'; credentialScopeKey: string;
}>): asserts snapshot is AcquiredSessionFollowRulesSnapshot {
    if (snapshot.status !== 'ready') throw new Error(snapshot.reason);
    if (!areServerProfileIdentifiersEquivalent(snapshot.serverId, current.serverId)
        || snapshot.accountId !== current.accountId || snapshot.credentialScopeKey !== current.credentialScopeKey) {
        throw new Error('scope-retired');
    }
    if (snapshot.mode !== current.mode) throw new Error('account-mode-mismatch');
}

/** Complete private census: an unreadable neighbor cannot become an empty rule set. */
export async function readSessionFollowRuleCensus(params: Readonly<{
    mode: 'plain' | 'e2ee';
    material: AccountScopedCryptoMaterial | null;
    request(path: string, init?: RequestInit): Promise<Response>;
    assertCurrent(): void;
    signal?: AbortSignal;
}>): Promise<readonly OpenedSessionFollowRule[]> {
    params.assertCurrent();
    const response = await params.request(SESSION_FOLLOW_RULES_ROUTE_V1, { method: 'GET', signal: params.signal });
    params.assertCurrent();
    if (!response.ok) throw new Error(response.status === 401 ? 'unauthorized' : response.status === 403 ? 'forbidden'
        : response.status === 404 ? 'unsupported' : 'unreachable');
    const value = ListSessionFollowRulesResponseV1Schema.parse(await response.json());
    params.assertCurrent();
    return value.rules.map(({ content, ...rule }) => {
        const opened = openSessionFollowRuleContentV1({ ...rule, content, mode: params.mode, material: params.material });
        if (opened.status !== 'opened') throw new Error(opened.reason);
        return { ...rule, definition: opened.definition };
    });
}

type SessionFollowRuleReadOptions = Readonly<{
    expectedAccountId?: string; rules?: SessionFollowRulesReadResult;
}>;

/** The ordinary captured Action context owns both private-rule projections. */
async function acquireSessionFollowRules(serverId: string, signal: AbortSignal | undefined,
    options: SessionFollowRuleReadOptions | undefined, includeDefaultPreferences: boolean,
): Promise<SessionFollowRulesReadResult> {
    if (options?.rules?.status === 'unavailable') return options.rules;
    if (isEmbedWindowContext()) return { status: 'unavailable', reason: 'unreachable' };
    if (!options?.rules) {
        const scopeServerId = resolveServerProfileScopeIdForIdentifier(serverId) || serverId;
        const readKey = JSON.stringify([
            'session-follow-rules-v1',
            scopeServerId,
            options?.expectedAccountId ?? null,
            readHomeAccountReadRevision(serverId),
            includeDefaultPreferences,
        ]);
        try {
            return await followRulesReads.run(
                readKey,
                (sharedSignal) => runAcquireSessionFollowRules(serverId, sharedSignal, options, includeDefaultPreferences),
                { scope: 'session-follow-rules', signal },
            );
        } catch (error) {
            return { status: 'unavailable', reason: classifyAccountStorageReadFailure(error, signal) };
        }
    }
    return await runAcquireSessionFollowRules(serverId, signal, options, includeDefaultPreferences);
}

async function runAcquireSessionFollowRules(serverId: string, signal: AbortSignal | undefined,
    options: SessionFollowRuleReadOptions | undefined, includeDefaultPreferences: boolean,
): Promise<SessionFollowRulesReadResult> {
    try {
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const context = await captureLazyActionAccountContext(serverId, signal);
        try {
            context.assertCurrent();
            if (options?.expectedAccountId !== undefined && context.accountId !== options.expectedAccountId) throw new Error('scope-retired');
            const readAdmission = () => resolveAccountStorageOpeningMaterial(context.credentials, {
                serverId: context.serverId,
                readIdentity: () => context.readBorrowedAccountEncryptionCurrentness(signal),
            });
            const account = await readAdmission();
            context.assertCurrent();
            const provenance = { serverId: context.serverId, accountId: context.accountId, mode: account.mode,
                credentialScopeKey: resolveAuthCredentialsScopeKey(context.credentials) };
            if (options?.rules) assertSessionFollowRulesScope(options.rules, provenance);
            const readDefaults = async () => {
                if (!includeDefaultPreferences) return undefined;
                if (options?.rules?.status === 'ready' && options.rules.defaultPreferences) return options.rules.defaultPreferences;
                const response = await context.request(SESSION_FOLLOW_HTTP_PATHS_V1.preferences, { method: 'GET', signal });
                context.assertCurrent();
                if (!response.ok) throw new Error(response.status === 401 ? 'unauthorized'
                    : response.status === 403 ? 'forbidden' : response.status === 404 ? 'unsupported' : 'unreachable');
                return SessionAutoFollowPreferencesResponseSchema.parse(await response.json());
            };
            const censusScopeKey = JSON.stringify([
                'session-follow-rule-census-v1',
                resolveServerProfileScopeIdForIdentifier(context.serverId) || context.serverId,
                context.accountId,
                provenance.credentialScopeKey,
                account.mode,
                readHomeAccountReadRevision(context.serverId),
            ]);
            const [rules, defaultPreferences] = await Promise.all([options?.rules?.status === 'ready'
                ? options.rules.rules
                : followRuleCensusReads.run(censusScopeKey, (sharedSignal) => readSessionFollowRuleCensus({
                    mode: account.mode,
                    material: account.material,
                    request: context.request, assertCurrent: context.assertCurrent, signal: sharedSignal,
                }), { scope: 'session-follow-rule-census', signal }), readDefaults()]);
            context.assertCurrent();
            const current = await readAdmission();
            context.assertCurrent();
            if (current.mode !== account.mode) return { status: 'unavailable', reason: 'account-mode-mismatch' };
            if (options?.rules?.status === 'ready' && (!includeDefaultPreferences || options.rules.defaultPreferences)) return options.rules;
            return { status: 'ready', ...provenance, rules, ...(defaultPreferences ? { defaultPreferences } : {}) };
        } finally { context.dispose(); }
    } catch (error) {
        return { status: 'unavailable', reason: classifyAccountStorageReadFailure(error, signal) };
    }
}

/** Rule previews and Following need the private census, independent of Activity defaults. */
export function readSessionFollowRuleInputs(serverId: string, signal?: AbortSignal, options?: SessionFollowRuleReadOptions
): Promise<SessionFollowRulesReadResult> {
    return acquireSessionFollowRules(serverId, signal, options, false);
}

/** Activity also needs the operational preferences that normalize into personal default rules. */
export function readSessionFollowRules(serverId: string, signal?: AbortSignal, options?: SessionFollowRuleReadOptions
): Promise<SessionFollowRulesReadResult> {
    return acquireSessionFollowRules(serverId, signal, options, true);
}
