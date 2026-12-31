import * as React from 'react';

import { Modal } from '@/modal';
import { subscribeAccountEncryptionModeCacheInvalidation } from '@/sync/api/account/apiAccountEncryptionMode';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { deletePendingMessageV2 } from '@/sync/engine/pending/pendingQueueV2';
import { captureLazyActionAccountContext, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { findManualPreparedBotStart } from '@/sync/ops/actions/sessionSpawnNewAction';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { t } from '@/text';
import { captureExceptionIfEnabled } from '@/utils/system/sentry';

type PreparedBotStart = Awaited<ReturnType<typeof findManualPreparedBotStart>>;
type ReadyReceipt = Readonly<{ kind: 'ready'; start: PreparedBotStart; withdrawn: boolean }>;
type ReceiptRead = ReadyReceipt | Readonly<{ kind: 'unreachable' | 'retired' }>;
type ReceiptReader = Readonly<{
    key: string;
    signal: AbortSignal;
    current: () => Promise<ReceiptRead>;
    refresh: () => Promise<ReceiptRead>;
}>;

export function usePreparedBotStartReceipt(scope: ServerAccountScope | null, requestId: string | null, creating: boolean) {
    const serverId = scope?.serverId;
    const accountId = scope?.accountId;
    const key = serverId && accountId && requestId ? JSON.stringify([serverId, accountId, requestId]) : null;
    const [observation, setObservation] = React.useState<{ key: string; receipt: ReadyReceipt } | null>(null);
    const readerRef = React.useRef<ReceiptReader | null>(null);
    const current = observation?.key === key ? observation.receipt : null;
    const start = current?.start ?? null;
    const resolved = key === null || current !== null;
    const withdrawn = current?.withdrawn === true;

    React.useEffect(() => {
        if (!key || !requestId || !serverId || !accountId || creating) return;
        const cancellation = new AbortController();
        const signal = cancellation.signal;
        let sessionId: string | undefined;
        let waitingMachineId: string | undefined;
        let lastReady: ReadyReceipt | null = null;
        let reading: Promise<ReceiptRead> | null = null;
        let followingRead: Promise<ReceiptRead> | null = null;
        const observe = async (): Promise<ReceiptRead> => {
            if (signal.aborted) return { kind: 'retired' };
            let account: LazyActionAccountContext | null = null;
            try {
                account = await captureLazyActionAccountContext(serverId, signal, undefined, { serverId, accountId });
                const found = await findManualPreparedBotStart(account, requestId);
                if (signal.aborted || !account.accountLifetime.isCurrent()) return { kind: 'retired' };
                sessionId = found?.sessionId;
                const receipt: ReadyReceipt = {
                    kind: 'ready',
                    start: found && !found.withdrawn && (found.resendRequired || found.admitted && !found.archived) ? found : null,
                    withdrawn: found?.withdrawn === true,
                };
                waitingMachineId = receipt.start?.waiting?.machineId;
                lastReady = receipt;
                setObservation({ key, receipt });
                return receipt;
            } catch (error) {
                if (signal.aborted || account && !account.accountLifetime.isCurrent()) return { kind: 'retired' };
                lastReady = null;
                captureExceptionIfEnabled(error, { tags: { area: 'new_session', action: 'recover_prepared_bot' } });
                return { kind: 'unreachable' };
            } finally {
                account?.dispose();
            }
        };
        const read = () => reading ??= observe().finally(() => { reading = null; });
        const refresh = () => {
            if (!reading) return read();
            // A push or failed withdrawal can settle after the current read began.
            return followingRead ??= reading.then(() => {
                followingRead = null;
                return read();
            });
        };
        readerRef.current = {
            key,
            signal,
            current: () => reading ?? (lastReady ? Promise.resolve(lastReady) : read()),
            refresh,
        };
        const release = subscribeHomeAccountChange(event => {
            const { changeKinds, entityIds } = event;
            if ((!changeKinds || changeKinds.includes('session'))
                && (!sessionId || !entityIds?.length || entityIds.includes(sessionId))) {
                void refresh();
            } else if (changeKinds?.includes('machine') && (waitingMachineId
                ? !entityIds?.length || entityIds.includes(waitingMachineId) : reading && !lastReady)) {
                void refresh();
            }
        }, { serverIds: [serverId], reconnect: 'refresh' });
        const releaseEncryption = subscribeAccountEncryptionModeCacheInvalidation(event => {
            if ((waitingMachineId || reading && !lastReady) && event.reason !== 'scope-reset') void refresh();
        }, serverId);
        void read();
        return () => {
            readerRef.current = null;
            cancellation.abort();
            release();
            releaseEncryption();
        };
    }, [accountId, creating, key, requestId, serverId]);

    const readCurrent = async (): Promise<ReceiptRead> => {
        const reader = readerRef.current;
        if (!reader || reader.key !== key) return { kind: 'retired' };
        const result = await reader.current();
        if (reader !== readerRef.current) return { kind: 'retired' };
        if (result.kind === 'unreachable') Modal.alert(t('common.error'), t('settingsPlugins.targetSelection.unreachableThisHome'));
        return result;
    };

    const withdraw = async (target = start) => {
        const reader = readerRef.current;
        if (!serverId || !accountId || !target || !reader || reader.key !== key) return false;
        const scope = { serverId, accountId };
        let account: LazyActionAccountContext | null = null;
        try {
            const targetAccount = await captureLazyActionAccountContext(serverId, reader.signal, undefined, scope);
            account = targetAccount;
            const outcome = await deletePendingMessageV2({
                sessionId: target.sessionId, pendingId: target.localId, withdraw: true, outboxScope: scope,
                request: (path, init) => targetAccount.request(path, init, { retry: 'none' }),
                isOutboxScopeCurrent: targetAccount.accountLifetime.isCurrent,
            });
            if (reader !== readerRef.current || !account.accountLifetime.isCurrent()) return false;
            if (outcome === 'removed') return true;
        } catch (error) {
            if (reader !== readerRef.current || account && !account.accountLifetime.isCurrent()) return false;
            captureExceptionIfEnabled(error, { tags: { area: 'session', action: 'withdraw_prepared_bot' } });
        } finally {
            account?.dispose();
        }
        void reader.refresh();
        Modal.alert(t('common.error'), t('session.pendingMessages.errors.updateFailed'));
        return false;
    };

    return { start, resolved, withdrawn, readCurrent, withdraw };
}
