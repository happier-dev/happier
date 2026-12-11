import { MachineRemoteAlertV1Schema, type MachineRemoteAlertV1 } from '@happier-dev/protocol/push/machineRemoteAlert';
import { AccountRemoteAlertPolicyBindingV1Schema, resolveAccountRemoteAlertPolicyCurrentness, resolveRemoteAlertPolicyDecision,
    type AccountRemoteAlertPolicyV1 } from '@happier-dev/protocol/account/settings/accountRemoteAlertPolicy';
import { resolveExpoNotificationSoundName, resolvePushNotificationAndroidChannelId } from '@happier-dev/protocol/push/pushNotificationActions';
import { resolveAttentionPushSoundId } from '@happier-dev/protocol/account/settings/attentionDeliveryPolicyDecision';
import { shouldMuteMobileAlertsForComputerFocus } from '@happier-dev/protocol/account/settings/attentionDeliveryPolicyDecision';
import { eventRouter } from '@/app/events/eventRouter';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db, getDbProviderFromEnv } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks, portableQueryMaxChunkSize } from '@/storage/portableQueryChunks';
import { storageSql } from '@/storage/storageSql';
import { log } from '@/utils/logging/log';
import { sendAccountExpoPushMessages, type AccountPushDelivery } from '../accountPushTransport';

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
    return inTx(async tx => {
        const { sql, identifier } = storageSql();
        const key = identifier('key');
        // SQLite enters a writer transaction with BEGIN IMMEDIATE. Server databases
        // lock matching pending requests so only their claiming submission can notify.
        const rowLock = getDbProviderFromEnv(process.env, 'postgres') === 'sqlite' ? sql.empty : sql.sql`FOR UPDATE`;
        const claimed = new Set<string>();
        for (const batch of portableQueryChunks({ values: keys, bindingsPerValue: 1, fixedBindings: 1 })) {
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
    machines: readonly Readonly<{ machineId: string; accountId: string }>[];
    phase: MachineRemoteAlertV1['phase'];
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
        const tokens: Array<{ accountId: string; token: string; remoteAlerts: unknown }> = [];
        for (const chunk of portableQueryChunks({ values: accountIds, bindingsPerValue: 1, fixedBindings: 1 })) {
            const chunkIds = [...chunk];
            const [accountBatch, tokenBatch] = await Promise.all([
                db.account.findMany({ where: { id: { in: chunkIds } },
                    select: { id: true, settingsVersion: true, remoteAlertPolicy: true } }),
                db.accountPushToken.findMany({ where: { accountId: { in: chunkIds } },
                    select: { accountId: true, token: true, remoteAlerts: true } }),
            ]);
            accounts.push(...accountBatch);
            tokens.push(...tokenBatch);
        }
        const now = new Date();
        const serverId = await getOrCreateServerIdentityId(process.env);
        const deliveries: AccountPushDelivery[] = [];
        // Consume a requested return even if current delivery policy suppresses
        // it, so a later outage cannot revive the earlier one-shot request.
        const recoveryClaims = params.phase === 'recovered'
            ? await claimMachineRecoveryNotices(machines.map(row => recoveryRequestKey(row.accountId, row.id)))
            : new Set<string>();
        const tokensByAccount = new Map<string, typeof tokens>();
        for (const token of tokens) {
            const devices = tokensByAccount.get(token.accountId);
            if (devices) devices.push(token);
            else tokensByAccount.set(token.accountId, [token]);
        }
        const enrolledByAccount = accounts.flatMap(account => {
            const current = resolveAccountRemoteAlertPolicyCurrentness(account.remoteAlertPolicy, account.settingsVersion);
            if (current.status !== 'current') return [];
            const policy = current.policy;
            const devices = tokensByAccount.get(account.id);
            if (!devices || !policy.events.machine_offline.enabled || !policy.channels.expo_push.enabled
                || !policy.channels.expo_push.events.machine_offline.enabled) return [];
            const accountMachines = machinesByAccount.get(account.id);
            if (!accountMachines || accountMachines.length === 0) return [];
            const enrolledMachineIds = new Set(policy.machineOffline.machineIds);
            const enrolled = accountMachines.filter(machine => enrolledMachineIds.has(machine.id));
            return enrolled.length > 0 ? [{ accountId: account.id, policy, devices, enrolled }] : [];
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
                    const soundId = resolveAttentionPushSoundId(decision);
                    const sound = resolveExpoNotificationSoundName(soundId);
                    deliveries.push({ accountId, token: token.token, message: {
                        to: token.token, title: 'Happier', body: params.phase === 'recovered'
                            ? 'A machine you follow is back online.' : 'A machine you follow went offline.',
                        ...(params.phase === 'recovered' ? { _contentAvailable: true } : {}),
                        ...(sound === null ? {} : { sound }),
                        channelId: resolvePushNotificationAndroidChannelId({ kind: 'ready', soundId }),
                        priority: decision.delivery === 'silent' ? 'normal' : 'high', mutableContent: true, data,
                    } });
                }
            }
        }
        await sendAccountExpoPushMessages(deliveries, 'machine-remote-alerts');
        for (const keys of portableQueryChunks({ values: [...recoveryClaims], bindingsPerValue: 1, fixedBindings: 1 })) {
            await db.simpleCache.deleteMany({ where: { key: { in: [...keys] }, value: 'submitted' } });
        }
    } catch (error) {
        // Optional push failure may not interrupt presence publication or change
        // the established timeout/heartbeat lifecycle.
        log({ module: 'machine-remote-alerts', level: 'warn', err: error }, 'Machine remote alert submission failed');
    }
}
