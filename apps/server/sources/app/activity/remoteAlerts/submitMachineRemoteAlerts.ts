import { MachineRemoteAlertV1Schema, type MachineRemoteAlertV1 } from '@happier-dev/protocol/push/machineRemoteAlert';
import { AccountRemoteAlertPolicyBindingV1Schema, resolveAccountRemoteAlertPolicyCurrentness, resolveRemoteAlertPolicyDecision,
    type AccountRemoteAlertPolicyV1 } from '@happier-dev/protocol/account/settings/accountRemoteAlertPolicy';
import { shouldMuteMobileAlertsForComputerFocus } from '@happier-dev/protocol/account/settings/attentionDeliveryPolicyDecision';
import { eventRouter } from '@/app/events/eventRouter';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db, getDbProviderFromEnv } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks, portableQueryMaxChunkSize } from '@/storage/portableQueryChunks';
import { storageSql } from '@/storage/storageSql';
import { log } from '@/utils/logging/log';
import { sendAccountExpoPushMessages, type AccountPushDelivery } from '../accountPushTransport';
import { buildRemoteAlertDelivery } from './remoteAlertMessage';

const recoveryRequestPrefix = (accountId: string) => `machine-remote-alert:recovery:${JSON.stringify(accountId)}:`;
const recoveryRequestKey = (accountId: string, machineId: string) => `${recoveryRequestPrefix(accountId)}${JSON.stringify(machineId)}`;

export function machineRecoveryNoticeRequestKey(accountId: string, machineId: string): string {
    return recoveryRequestKey(accountId, machineId);
}

/** Clears all Machine recovery notice markers owned by an erased Account. */
export async function eraseMachineRecoveryNoticeRequestsForAccountInTx(tx: Tx, accountId: string): Promise<void> {
    await tx.simpleCache.deleteMany({ where: { key: { startsWith: recoveryRequestPrefix(accountId) } } });
}

/** The settings CAS remembers only new enrollment while offline, for both UI and agent Actions. */
export async function reconcileMachineRecoveryNoticeRequestsInTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    previousPolicy: unknown;
    nextPolicy: AccountRemoteAlertPolicyV1 | null;
}>): Promise<void> {
    const machineIds = params.nextPolicy?.machineOffline.machineIds ?? [];
    const previous = AccountRemoteAlertPolicyBindingV1Schema.safeParse(params.previousPolicy);
    const previousIds = previous.success ? previous.data.policy.machineOffline.machineIds : [];
    const previousIdSet = new Set(previousIds);
    const prefix = recoveryRequestPrefix(params.accountId);
    const keepKeys = [...new Set(machineIds)].map(machineId => recoveryRequestKey(params.accountId, machineId));
    if (keepKeys.length <= portableQueryMaxChunkSize({ bindingsPerValue: 1, fixedBindings: 1 })) {
        await params.tx.simpleCache.deleteMany({ where: { key: {
            startsWith: prefix,
            notIn: keepKeys,
        } } });
    } else {
        const keepKeySet = new Set(keepKeys);
        const existingKeys = await params.tx.simpleCache.findMany({
            where: { key: { startsWith: prefix } },
            select: { key: true },
        });
        const staleKeys = existingKeys.filter(row => !keepKeySet.has(row.key)).map(row => row.key);
        for (const chunk of portableQueryChunks({ values: staleKeys, bindingsPerValue: 1 })) {
            await params.tx.simpleCache.deleteMany({ where: { key: { in: [...chunk] } } });
        }
    }
    const addedIds = machineIds.filter(machineId => !previousIdSet.has(machineId));
    if (addedIds.length === 0) return;
    const offlineIds: string[] = [];
    for (const chunk of portableQueryChunks({ values: [...new Set(addedIds)], bindingsPerValue: 1, fixedBindings: 3 })) {
        const offline = await params.tx.machine.findMany({ where: { accountId: params.accountId, id: { in: [...chunk] },
            active: false, revokedAt: null, replacedByMachineId: null }, select: { id: true } });
        for (const machine of offline) offlineIds.push(machine.id);
    }
    if (offlineIds.length === 0) return;
    const keys = offlineIds.map(machineId => recoveryRequestKey(params.accountId, machineId));
    for (const chunk of portableQueryChunks({ values: keys, bindingsPerValue: 1, fixedBindings: 1 })) {
        const chunkKeys = [...chunk];
        const existing = await params.tx.simpleCache.findMany({
            where: { key: { in: chunkKeys } },
            select: { key: true, value: true },
        });
        const existingByKey = new Map(existing.map(row => [row.key, row.value]));
        const toUpdate: string[] = [];
        const toCreate: Array<{ key: string; value: string }> = [];
        for (const key of chunkKeys) {
            const currentValue = existingByKey.get(key);
            if (currentValue === undefined) {
                toCreate.push({ key, value: 'pending' });
            } else if (currentValue !== 'pending') {
                toUpdate.push(key);
            }
        }
        if (toUpdate.length > 0) {
            await params.tx.simpleCache.updateMany({
                where: { key: { in: toUpdate } },
                data: { value: 'pending' },
            });
        }
        if (toCreate.length > 0) {
            await params.tx.simpleCache.createMany({ data: toCreate });
        }
    }
}

async function claimMachineRecoveryNotices(keys: readonly string[]): Promise<Set<string>> {
    if (keys.length === 0) return new Set<string>();
    let pendingKeys: readonly string[] = keys;
    // Ordinary recoveries rarely carry a one-shot recovery request (only armed when
    // opting in while the Machine is already offline). Check read-only before opening
    // a write inTx (BEGIN IMMEDIATE / SELECT ... FOR UPDATE) when no pending rows exist.
    if (typeof db.simpleCache.findMany === 'function') {
        const found: string[] = [];
        for (const batch of portableQueryChunks({ values: keys, bindingsPerValue: 1, fixedBindings: 1 })) {
            const rows = await db.simpleCache.findMany({
                where: { key: { in: [...batch] }, value: 'pending' },
                select: { key: true },
            });
            for (const row of rows) found.push(row.key);
        }
        if (found.length === 0) return new Set<string>();
        pendingKeys = found;
    }
    return inTx(async tx => {
        const { sql, identifier } = storageSql();
        const key = identifier('key');
        // SQLite enters a writer transaction with BEGIN IMMEDIATE. Server databases
        // lock matching pending requests so only their claiming submission can notify.
        const rowLock = getDbProviderFromEnv(process.env, 'postgres') === 'sqlite' ? sql.empty : sql.sql`FOR UPDATE`;
        const claimed = new Set<string>();
        for (const batch of portableQueryChunks({ values: pendingKeys, bindingsPerValue: 1, fixedBindings: 1 })) {
            const rows = await tx.$queryRaw<{ key: string }[]>(sql.sql`
                SELECT ${key} FROM ${identifier('SimpleCache')}
                WHERE ${key} IN (${sql.join(batch)}) AND ${identifier('value')} = ${'pending'}
                ORDER BY ${key} ${rowLock}
            `);
            if (rows.length === 0) continue;
            const selectedKeys = rows.map(row => row.key);
            await tx.simpleCache.updateMany({ where: { key: { in: selectedKeys } }, data: { value: 'submitted' } });
            for (const selectedKey of selectedKeys) claimed.add(selectedKey);
        }
        return claimed;
    });
}

/** Presence owns the transition; current Machine custody and published consent own delivery. */
export async function submitMachineRemoteAlerts(params: Readonly<{
    machines: readonly Readonly<{ machineId: string; accountId: string; caretakingReturn?: true }>[];
    phase: MachineRemoteAlertV1['phase'];
    onOfflineSubmitted?: (machineIds: ReadonlySet<string>) => Promise<void>;
}>): Promise<void> {
    if (params.machines.length === 0) return;
    try {
        // Recheck custody at submission, rather than disclosing an old owner's
        // Machine identity after ownership, revocation or replacement changes.
        const requestedAccountsByMachineId = new Map<string, Set<string>>();
        for (const { machineId, accountId } of params.machines) {
            let accountsForMachine = requestedAccountsByMachineId.get(machineId);
            if (!accountsForMachine) {
                accountsForMachine = new Set<string>();
                requestedAccountsByMachineId.set(machineId, accountsForMachine);
            }
            accountsForMachine.add(accountId);
        }
        const machines: Array<{ id: string; accountId: string }> = [];
        for (const chunk of portableQueryChunks({ values: [...requestedAccountsByMachineId.keys()], bindingsPerValue: 1, fixedBindings: 2 })) {
            const rows = await db.machine.findMany({
                where: { id: { in: [...chunk] }, revokedAt: null, replacedByMachineId: null },
                select: { id: true, accountId: true },
            });
            for (const row of rows) {
                if (requestedAccountsByMachineId.get(row.id)?.has(row.accountId)) {
                    machines.push(row);
                }
            }
        }
        if (machines.length === 0) return;
        const machinesByAccount = new Map<string, Array<{ id: string; accountId: string }>>();
        for (const machine of machines) {
            const accountId = machine.accountId;
            let list = machinesByAccount.get(accountId);
            if (!list) {
                list = [];
                machinesByAccount.set(accountId, list);
            }
            list.push(machine);
        }
        const accountIds = [...machinesByAccount.keys()];
        const accounts: Array<{ id: string; settingsVersion: number; remoteAlertPolicy: unknown }> = [];
        for (const chunk of portableQueryChunks({ values: accountIds, bindingsPerValue: 1, fixedBindings: 1 })) {
            const accountBatch = await db.account.findMany({
                where: { id: { in: [...chunk] } },
                select: { id: true, settingsVersion: true, remoteAlertPolicy: true },
            });
            accounts.push(...accountBatch);
        }
        const enrolledCandidates: Array<{
            accountId: string;
            policy: AccountRemoteAlertPolicyV1;
            enrolled: Array<{ id: string; accountId: string }>;
        }> = [];
        const recoveryClaimKeys: string[] = [];
        for (const account of accounts) {
            const accountMachines = machinesByAccount.get(account.id);
            if (!accountMachines || accountMachines.length === 0) continue;
            const current = resolveAccountRemoteAlertPolicyCurrentness(account.remoteAlertPolicy, account.settingsVersion);
            if (current.status === 'current') {
                const policy = current.policy;
                if (policy.machineOffline.machineIds.length === 0) continue;
                const enrolledMachineIds = new Set(policy.machineOffline.machineIds);
                const enrolled = accountMachines.filter(machine => enrolledMachineIds.has(machine.id));
                if (enrolled.length > 0) {
                    if (params.phase === 'recovered') {
                        for (const machine of enrolled) recoveryClaimKeys.push(recoveryRequestKey(account.id, machine.id));
                    }
                    if (policy.events.machine_offline.enabled && policy.channels.expo_push.enabled
                        && policy.channels.expo_push.events.machine_offline.enabled) {
                        enrolledCandidates.push({ accountId: account.id, policy, enrolled });
                    }
                }
                continue;
            }
            // Stale policy projections cannot authorize push delivery, but a previously
            // armed one-shot recovery request for an enrolled Machine is still consumed.
            if (params.phase === 'recovered' && account.remoteAlertPolicy != null) {
                const stored = AccountRemoteAlertPolicyBindingV1Schema.safeParse(account.remoteAlertPolicy);
                if (stored.success && stored.data.policy.machineOffline.machineIds.length > 0) {
                    const enrolledMachineIds = new Set(stored.data.policy.machineOffline.machineIds);
                    for (const machine of accountMachines) {
                        if (enrolledMachineIds.has(machine.id)) {
                            recoveryClaimKeys.push(recoveryRequestKey(account.id, machine.id));
                        }
                    }
                }
            }
        }
        if (enrolledCandidates.length === 0 && recoveryClaimKeys.length === 0) return;

        const now = new Date();
        const readTokensForEnrolled = async (): Promise<Array<{ accountId: string; token: string; remoteAlerts: unknown }>> => {
            if (enrolledCandidates.length === 0) return [];
            const rows: Array<{ accountId: string; token: string; remoteAlerts: unknown }> = [];
            for (const chunk of portableQueryChunks({
                values: enrolledCandidates.map(candidate => candidate.accountId),
                bindingsPerValue: 1,
                fixedBindings: 1,
            })) {
                rows.push(...await db.accountPushToken.findMany({
                    where: { accountId: { in: [...chunk] } },
                    select: { accountId: true, token: true, remoteAlerts: true },
                }));
            }
            return rows;
        };
        // Consume a requested return even if current delivery policy suppresses
        // it, so a later outage cannot revive the earlier one-shot request.
        const [tokens, serverId, recoveryClaims] = await Promise.all([
            readTokensForEnrolled(),
            enrolledCandidates.length > 0 ? getOrCreateServerIdentityId(process.env) : Promise.resolve(''),
            recoveryClaimKeys.length > 0 ? claimMachineRecoveryNotices(recoveryClaimKeys) : Promise.resolve(new Set<string>()),
        ]);
        if (params.phase === 'recovered') {
            for (const { accountId, machineId, caretakingReturn } of params.machines) {
                if (caretakingReturn) recoveryClaims.add(recoveryRequestKey(accountId, machineId));
            }
        }
        const deliveries: AccountPushDelivery[] = [];
        const offlineTargets = new Map<AccountPushDelivery, string>();
        const tokensByAccount = new Map<string, typeof tokens>();
        for (const token of tokens) {
            const devices = tokensByAccount.get(token.accountId);
            if (devices) devices.push(token);
            else tokensByAccount.set(token.accountId, [token]);
        }
        const enrolledByAccount = enrolledCandidates.flatMap(({ accountId, policy, enrolled }) => {
            const devices = tokensByAccount.get(accountId);
            return devices && devices.length > 0 ? [{ accountId, policy, devices, enrolled }] : [];
        });
        const focusCheckAccountIds = enrolledByAccount
            .filter(({ accountId, policy, enrolled }) => policy.mutePhoneWhenComputerFocused === true
                && (params.phase === 'offline' || enrolled.some(machine => recoveryClaims.has(recoveryRequestKey(accountId, machine.id)))))
            .map(({ accountId }) => accountId);
        const focused = focusCheckAccountIds.length > 0
            ? await eventRouter.hasFocusedComputerUiForAccounts(focusCheckAccountIds)
            : new Set<string>();
        for (const { accountId, policy, devices, enrolled } of enrolledByAccount) {
            const computerMuted = shouldMuteMobileAlertsForComputerFocus({
                mutePhoneWhenComputerFocused: policy.mutePhoneWhenComputerFocused, computerFocused: focused.has(accountId),
            });
            if (params.phase === 'offline' && computerMuted) continue;
            const deviceDecisions = devices.map(token => ({ token,
                decision: resolveRemoteAlertPolicyDecision({ accountPolicy: policy,
                    devicePolicy: token.remoteAlerts, event: 'machine_offline', now }) }));
            for (const machine of enrolled) {
                const notifyReturn = recoveryClaims.has(recoveryRequestKey(accountId, machine.id));
                for (const { token, decision } of deviceDecisions) {
                    if (!decision || (params.phase === 'offline' && decision.delivery === 'suppress')) continue;
                    const data = MachineRemoteAlertV1Schema.parse({ type: 'machine_alert', v: 1,
                        serverId, accountId, machineId: machine.id, phase: params.phase,
                        previewBehavior: decision.previewBehavior });
                    if (params.phase === 'recovered' && (!notifyReturn || computerMuted || decision.delivery === 'suppress')) {
                        // Dismissal is not a new alert: quiet hours and focused
                        // computer muting must not leave an obsolete notice up.
                        deliveries.push({ accountId, token: token.token,
                            message: { to: token.token, priority: 'normal', _contentAvailable: true, data } });
                        continue;
                    }
                    const delivery = buildRemoteAlertDelivery({ accountId, token: token.token, decision, data,
                        body: params.phase === 'recovered' ? 'A machine you follow is back online.' : 'A machine you follow went offline.' });
                    const message = { ...delivery, message: { ...delivery.message, mutableContent: true,
                        ...(params.phase === 'recovered' ? { _contentAvailable: true } : {}) } };
                    deliveries.push(message);
                    if (params.phase === 'offline' && params.onOfflineSubmitted) offlineTargets.set(message, machine.id);
                }
            }
        }
        if (deliveries.length > 0) {
            const result = await sendAccountExpoPushMessages(deliveries, 'machine-remote-alerts');
            if (params.onOfflineSubmitted) {
                const machineIds = new Set<string>();
                for (const delivery of result.accepted) {
                    const machineId = offlineTargets.get(delivery);
                    if (machineId) machineIds.add(machineId);
                }
                if (machineIds.size) await params.onOfflineSubmitted(machineIds);
            }
        }
        for (const keys of portableQueryChunks({ values: [...recoveryClaims], bindingsPerValue: 1, fixedBindings: 1 })) {
            await db.simpleCache.deleteMany({ where: { key: { in: [...keys] }, value: 'submitted' } });
        }
    } catch (error) {
        // Optional push failure may not interrupt presence publication or change
        // the established timeout/heartbeat lifecycle.
        log({ module: 'machine-remote-alerts', level: 'warn', err: error }, 'Machine remote alert submission failed');
    }
}
