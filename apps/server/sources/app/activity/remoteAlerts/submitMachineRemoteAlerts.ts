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
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { storageSql } from '@/storage/storageSql';
import { log } from '@/utils/logging/log';
import { sendAccountExpoPushMessages, type AccountPushDelivery } from '../accountPushTransport';

const recoveryRequestPrefix = (accountId: string) => `machine-remote-alert:recovery:${JSON.stringify(accountId)}:`;
const recoveryRequestKey = (accountId: string, machineId: string) => `${recoveryRequestPrefix(accountId)}${JSON.stringify(machineId)}`;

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
    await params.tx.simpleCache.deleteMany({ where: { key: {
        startsWith: recoveryRequestPrefix(params.accountId),
        notIn: machineIds.map(machineId => recoveryRequestKey(params.accountId, machineId)),
    } } });
    const addedIds = machineIds.filter(machineId => !previousIds.includes(machineId));
    if (addedIds.length === 0) return;
    const offline = await params.tx.machine.findMany({ where: { accountId: params.accountId, id: { in: addedIds },
        active: false, revokedAt: null, replacedByMachineId: null }, select: { id: true } });
    for (const machine of offline) {
        const key = recoveryRequestKey(params.accountId, machine.id);
        await params.tx.simpleCache.upsert({ where: { key }, create: { key, value: 'pending' }, update: { value: 'pending' } });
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
        const machines = await db.machine.findMany({
            where: { OR: params.machines.map(({ machineId, accountId }) => ({ id: machineId, accountId })),
                revokedAt: null, replacedByMachineId: null },
            select: { id: true, accountId: true },
        });
        if (machines.length === 0) return;
        const accountIds = [...new Set(machines.map(machine => machine.accountId))];
        const [accounts, tokens] = await Promise.all([
            db.account.findMany({ where: { id: { in: accountIds } },
                select: { id: true, settingsVersion: true, remoteAlertPolicy: true } }),
            db.accountPushToken.findMany({ where: { accountId: { in: accountIds } },
                select: { accountId: true, token: true, remoteAlerts: true } }),
        ]);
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
            const enrolled = machines.filter(machine => machine.accountId === account.id
                && policy.machineOffline.machineIds.includes(machine.id));
            return enrolled.length > 0 ? [{ accountId: account.id, policy, devices, enrolled }] : [];
        });
        const focused = await eventRouter.hasFocusedComputerUiForAccounts(enrolledByAccount
            .filter(({ accountId, policy, enrolled }) => policy.mutePhoneWhenComputerFocused === true
                && (params.phase === 'offline' || enrolled.some(machine => recoveryClaims.has(recoveryRequestKey(accountId, machine.id)))))
            .map(({ accountId }) => accountId));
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
