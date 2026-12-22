import * as React from 'react';
import {
    INSTALLED_BACKUP_OUTCOMES_KV_PREFIX_V1,
    type InstalledBackupOutcomesRowReadV1,
} from '@happier-dev/protocol/deployments/installedBackupOutcomesV1';
import { openAccountKvJsonRow } from '@happier-dev/protocol/crypto/accountKvCipher';
import { kvBulkGet } from '@/sync/api/account/apiKv';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { subscribeKvPrefixChanges } from '@/sync/engine/socket/kvUpdateDispatcher';
import { createUiAccountKvCipherForStorageContext } from '@/sync/ops/account/accountKvJsonTransport';
import { captureLazyActionAccountContext, withActionAccountRequestSignal } from '@/sync/ops/actions/actionAccountContext';
import {
    classifyInstalledBackupOutcomesRowForTarget,
    EMPTY_INSTALLED_BACKUP_OUTCOMES_PAGE,
    evaluateInstalledBackupOutcomeOwnerEligibility,
    LOADING_INSTALLED_BACKUP_OUTCOME_STATE,
    observeInstalledBackupOutcomes,
    type InstalledBackupOutcomeReadState,
    type InstalledBackupOutcomesPageRead,
    type InstalledBackupOutcomeTarget,
} from './installedBackupOutcomes';

// The Account KV bulk read endpoint accepts up to 100 exact keys per request.
const KV_BULK_GET_CHUNK_SIZE = 100;

type ScopedPublishedPage = Readonly<{
    scopeKey: string;
    page: InstalledBackupOutcomesPageRead;
}>;

function buildScopeKey(scope: ServerAccountScope | null): string | null {
    return scope ? `${scope.serverId}\0${scope.accountId}` : null;
}

function projectPageForCurrentScopeAndTargets(
    scope: ServerAccountScope,
    targets: readonly InstalledBackupOutcomeTarget[],
    publishedForCurrentScope: InstalledBackupOutcomesPageRead | null,
): InstalledBackupOutcomesPageRead {
    const byEnvironmentId = new Map<string, InstalledBackupOutcomeReadState>();
    let pending = false;
    for (const target of targets) {
        if (byEnvironmentId.has(target.environmentId)) continue;
        const verdict = evaluateInstalledBackupOutcomeOwnerEligibility(scope, target);
        if (!verdict.eligible) {
            byEnvironmentId.set(target.environmentId, { status: 'refused', reason: verdict.reason });
            continue;
        }
        const state = publishedForCurrentScope?.byEnvironmentId.get(target.environmentId);
        if (!state || state.status === 'refused') {
            pending = true;
            byEnvironmentId.set(target.environmentId, LOADING_INSTALLED_BACKUP_OUTCOME_STATE);
            continue;
        }
        if (state.status === 'loading') pending = true;
        byEnvironmentId.set(target.environmentId, state);
    }
    if (publishedForCurrentScope
        && publishedForCurrentScope.pending === pending
        && publishedForCurrentScope.byEnvironmentId.size === byEnvironmentId.size
        && [...byEnvironmentId].every(([envId, state]) => publishedForCurrentScope.byEnvironmentId.get(envId) === state)) {
        return publishedForCurrentScope;
    }
    return {
        byEnvironmentId,
        pending,
        ...(publishedForCurrentScope?.refreshError ? { refreshError: publishedForCurrentScope.refreshError } : {}),
    };
}

export function useInstalledBackupOutcomes(
    scope: ServerAccountScope | null,
    demanded: boolean,
    targets: readonly InstalledBackupOutcomeTarget[],
): Readonly<{ page: InstalledBackupOutcomesPageRead; retry: () => void }> {
    const scopeKey = buildScopeKey(scope);
    const [published, setPublished] = React.useState<ScopedPublishedPage | null>(null);
    const observerRef = React.useRef<ReturnType<typeof observeInstalledBackupOutcomes> | null>(null);
    const targetsRef = React.useRef(targets);
    targetsRef.current = targets;

    React.useEffect(() => {
        if (!demanded || !scope || !scopeKey) {
            observerRef.current?.dispose();
            observerRef.current = null;
            setPublished(null);
            return;
        }

        // Clear any prior Account/Home facts immediately on scope switch.
        setPublished(previous => (previous?.scopeKey === scopeKey ? previous : null));

        const controller = new AbortController();
        const signal = controller.signal;
        let disposed = false;
        let accountContext: Awaited<ReturnType<typeof captureLazyActionAccountContext>> | null = null;
        let retirement: Readonly<{ dispose(): void }> | null = null;

        void captureLazyActionAccountContext(scope.serverId, signal, undefined, scope).then(account => {
            if (disposed || signal.aborted || !areServerAccountScopesEqual(account.accountLifetime.scope, scope)) {
                account.dispose();
                return;
            }
            accountContext = account;
            retirement = account.accountLifetime.onRetire(() => {
                controller.abort();
                observerRef.current?.dispose();
                observerRef.current = null;
                if (!disposed) {
                    setPublished(previous => (previous?.scopeKey === scopeKey ? null : previous));
                }
            });
            const shouldContinue = () => !disposed && !signal.aborted && account.accountLifetime.isCurrent();

            const targetByKey = (currentTargets: readonly InstalledBackupOutcomeTarget[]) => {
                const map = new Map<string, InstalledBackupOutcomeTarget>();
                for (const target of currentTargets) {
                    const verdict = evaluateInstalledBackupOutcomeOwnerEligibility(scope, target);
                    if (verdict.eligible) map.set(verdict.kvKey, target);
                }
                return map;
            };

            const observer = observeInstalledBackupOutcomes({
                scope,
                targets: targetsRef.current,
                signal,
                async readBatch(keys, readSignal) {
                    return withActionAccountRequestSignal(account, readSignal, async ownedSignal => {
                        const { accountMode, encryption } = await account.resolveAccountEncryption(ownedSignal);
                        const requireCurrent = () => {
                            account.assertCurrent();
                            ownedSignal?.throwIfAborted();
                        };
                        const cipher = createUiAccountKvCipherForStorageContext(account.credentials, {
                            mode: accountMode,
                            encryption,
                        });
                        const lookup = targetByKey(targetsRef.current);
                        const result = new Map<string, InstalledBackupOutcomesRowReadV1>();
                        for (let offset = 0; offset < keys.length; offset += KV_BULK_GET_CHUNK_SIZE) {
                            const chunk = keys.slice(offset, offset + KV_BULK_GET_CHUNK_SIZE);
                            const { values } = await kvBulkGet(account.credentials, chunk, {
                                request: (path, init, options) => account.request(path, { ...init, signal: ownedSignal }, options),
                                retry: 'none',
                            });
                            requireCurrent();
                            const byKey = new Map(values.map(item => [item.key, item]));
                            for (const key of chunk) {
                                const row = byKey.get(key);
                                const target = lookup.get(key);
                                if (!row || !target) {
                                    result.set(key, { kind: 'absent' });
                                    continue;
                                }
                                const opened = await openAccountKvJsonRow({ row, cipher, requireCurrent });
                                if (opened.tombstone || opened.value === null) {
                                    result.set(key, { kind: 'absent' });
                                    continue;
                                }
                                result.set(key, classifyInstalledBackupOutcomesRowForTarget(opened.value, target));
                            }
                        }
                        return result;
                    });
                },
                subscribeInvalidation: listener => subscribeKvPrefixChanges(
                    INSTALLED_BACKUP_OUTCOMES_KV_PREFIX_V1,
                    listener,
                    { credentials: account.credentials, shouldContinue },
                ),
                publish: next => {
                    if (!disposed && !signal.aborted && account.accountLifetime.isCurrent()) {
                        setPublished({ scopeKey, page: next });
                    }
                },
            });
            observerRef.current = observer;
        }).catch(error => {
            if (disposed || signal.aborted) return;
            const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
                ? error.code : 'account_scope_unavailable';
            const byEnvironmentId = new Map<string, InstalledBackupOutcomeReadState>();
            for (const target of targetsRef.current) {
                const verdict = evaluateInstalledBackupOutcomeOwnerEligibility(scope, target);
                byEnvironmentId.set(target.environmentId, verdict.eligible
                    ? { status: 'unavailable', code }
                    : { status: 'refused', reason: verdict.reason });
            }
            setPublished({ scopeKey, page: { byEnvironmentId, pending: false, refreshError: { code } } });
        });

        return () => {
            disposed = true;
            controller.abort();
            observerRef.current?.dispose();
            observerRef.current = null;
            retirement?.dispose();
            retirement = null;
            accountContext?.dispose();
            accountContext = null;
        };
    }, [scopeKey, demanded]);

    React.useEffect(() => {
        if (demanded && scope) observerRef.current?.setTargets(targets);
    }, [demanded, scopeKey, targets]);

    const page = React.useMemo<InstalledBackupOutcomesPageRead>(() => {
        if (!demanded || !scope || !scopeKey) return EMPTY_INSTALLED_BACKUP_OUTCOMES_PAGE;
        const currentPublished = published?.scopeKey === scopeKey ? published.page : null;
        return projectPageForCurrentScopeAndTargets(scope, targets, currentPublished);
    }, [demanded, scope, scopeKey, targets, published]);

    const retry = React.useCallback(() => {
        observerRef.current?.retry();
    }, []);

    return React.useMemo(() => ({ page, retry }), [page, retry]);
}
