import {
    REQUESTER_MACHINE_NOTICE_PREFIX,
    claimPendingRequesterMachineNotice,
    recordRequesterMachineNotice,
    requesterMachineNoticeKey,
    wasToldOfRequesterMachineUse,
} from '@happier-dev/protocol/machines/managed/requesterMachineNotice';
import { projectAccountEncryptionIdentity } from '@happier-dev/sync-client';

import { Modal } from '@/modal';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { storage } from '@/sync/domains/state/storageStore';
import { t } from '@/text';
import { keepHyphenatedNameTogether, readDisplayedMachineName } from '@/utils/sessions/machineDisplayNames';
import { presentRequesterMachineNotice } from '@/components/machines/managed/requesterDisclosureNotice';
import { kvList } from '@/sync/api/account/apiKv';
import { resolveAccountStorageContext } from '@/sync/encryption/accountStorageContext';
import { subscribeKvPrefixChanges } from '@/sync/engine/socket/kvUpdateDispatcher';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createAccountKvJsonTransport, openUiAccountKvJsonRow } from './accountKvJsonTransport';

const REQUESTER_MACHINE_NOTICE_PAGE_LIMIT = 100;

type NoticeAccount = Pick<LazyActionAccountContext,
    'serverId' | 'serverIdentityId' | 'credentials' | 'request' | 'accountLifetime' | 'resolveAccountEncryption'>
    & Partial<Pick<LazyActionAccountContext, 'readBorrowedAccountEncryptionCurrentness'>>;

/** The admitted Action proceeds independently of the notice. */
export function tellRequesterMachineUseOnce(
    account: NoticeAccount, serverIdentityId: string, machineId: string,
): void {
    void (async () => {
        const shouldContinue = account.accountLifetime.isCurrent;
        const { encryption } = await account.resolveAccountEncryption();
        const { compareAndSet } = createAccountKvJsonTransport({
            credentials: account.credentials, request: account.request, shouldContinue, encryption, key: requesterMachineNoticeKey(machineId),
        });
        if (await recordRequesterMachineNotice(compareAndSet) && shouldContinue()) {
            presentRequesterMachineNotice({ serverId: account.serverId, serverIdentityId, machineId });
        }
    })().catch(() => { /* The next use can claim an unwritten notice. */ });
}

/**
 * Before the first use of another person's Machine, say what that person can see (owner ruling 12-10, wording
 * 3.11–3.13). A Full use hands over a sign-in made for that Machine and offers Restricted; a start the Home made scoped
 * (`startsScoped`, PQ-PATH2 U5) says what the Sessions expose and only asks to Start. An encrypted Account's scoped
 * start on a Full Machine brings such a sign-in too, and the question says so; every other scoped start brings none.
 * The Account KV told-once row is the memory, so an answer on any device counts. Continue and Restrict both record
 * it, so the same news isn't told again; Cancel leaves it unrecorded. A yes to a start without a sign-in doesn't cover
 * one that brings it. An unreadable row asks rather than skipping.
 */
export async function askBeforeFirstMachineUse(account: NoticeAccount, params: Readonly<{
    serverId: string; machineId: string; owner: string; canRestrict: boolean; startsScoped: boolean; fullAccess: boolean;
}>): Promise<'told' | 'continue' | 'restrict' | 'dismissed'> {
    const { accountMode, encryption } = await account.resolveAccountEncryption();
    const transport = createAccountKvJsonTransport({ credentials: account.credentials, request: account.request,
        shouldContinue: account.accountLifetime.isCurrent, encryption, key: requesterMachineNoticeKey(params.machineId) });
    const row = await transport.read().catch(() => null);
    const sendsSignIn = !params.startsScoped || params.fullAccess && accountMode === 'e2ee';
    if (wasToldOfRequesterMachineUse(row?.value, sendsSignIn)) return 'told';
    const record = resolveServerScopedMachine(storage.getState(), params.serverId, params.machineId);
    const machine = keepHyphenatedNameTogether(readDisplayedMachineName(record) ?? params.machineId);
    // The buttons' callbacks set it; a plain annotation would narrow it to 'dismissed' at the read below.
    let answer = 'dismissed' as 'continue' | 'restrict' | 'dismissed';
    const cancel = { text: t('common.cancel'), style: 'cancel' as const };
    if (params.startsScoped) await Modal.alertAsync(
        t('machines.sharing.accessClass.scopedStartTitle', { owner: params.owner }),
        t('machines.sharing.accessClass.scopedStartBody', { owner: params.owner, machine, sendsSignIn }),
        [cancel, { text: t('machines.sharing.accessClass.scopedStartContinue'), onPress: () => { answer = 'continue'; } }],
    );
    else await Modal.alertAsync(
        t('machines.sharing.accessClass.firstUseTitle', { owner: params.owner }),
        t('machines.sharing.accessClass.firstUseBody', { owner: params.owner, machine }),
        [
            cancel,
            ...(params.canRestrict ? [{ text: t('machines.sharing.accessClass.firstUseRestrict'), onPress: () => { answer = 'restrict'; } }] : []),
            { text: t('machines.sharing.accessClass.firstUseContinue'), onPress: () => { answer = 'continue'; } },
        ],
    );
    if (answer !== 'dismissed') await recordRequesterMachineNotice(transport.compareAndSet, { sendsSignIn }).catch(() => false);
    return answer;
}

/** Deliver Agent-originated notices through the existing Account push and catch-up stream. */
export function observeRequesterMachineNotices(account: NoticeAccount): () => void {
    const { credentials, request, serverId } = account;
    const serverIdentityId = account.serverIdentityId ?? serverId;
    let stopped = false;
    const shouldContinue = () => !stopped && account.accountLifetime.isCurrent();
    const requireCurrent = () => {
        if (!shouldContinue()) throw new Error('Requester Machine notice Account retired');
    };
    const readBorrowed = account.readBorrowedAccountEncryptionCurrentness;
    const readIdentity = readBorrowed
        ? async () => projectAccountEncryptionIdentity(await readBorrowed())
        : undefined;
    const claimedKeys = new Set<string>();
    const transport = (key: string) => createAccountKvJsonTransport({
        credentials, request, shouldContinue, key, ...(readIdentity ? { readIdentity } : {}),
    });
    const claim = async (key: string, row: Readonly<{ value: unknown; version: number }>) => {
        if (row.value === true) {
            claimedKeys.add(key);
            return;
        }
        const claimed = await claimPendingRequesterMachineNotice(transport(key).compareAndSet, row);
        if (claimed) {
            claimedKeys.add(key);
            if (shouldContinue()) presentRequesterMachineNotice({
                serverId, serverIdentityId, machineId: key.slice(REQUESTER_MACHINE_NOTICE_PREFIX.length),
            });
        }
    };
    const catchUp = async () => {
        const context = await resolveAccountStorageContext(credentials, {
            request, usage: 'identity', ...(readIdentity ? { readIdentity } : {}),
        });
        let afterKey: string | undefined;
        while (shouldContinue()) {
            const { items } = await kvList(credentials, {
                prefix: REQUESTER_MACHINE_NOTICE_PREFIX, afterKey, limit: REQUESTER_MACHINE_NOTICE_PAGE_LIMIT, request, retry: 'none',
            });
            for (const row of items) {
                await claim(row.key, await openUiAccountKvJsonRow({ credentials, context, row, requireCurrent }));
            }
            afterKey = items.at(-1)?.key;
            if (!afterKey || items.length < REQUESTER_MACHINE_NOTICE_PAGE_LIMIT) return;
        }
    };
    const dispose = subscribeKvPrefixChanges(REQUESTER_MACHINE_NOTICE_PREFIX, changes => {
        if (changes.some(({ key }) => key === null)) {
            void catchUp().catch(() => {});
            return;
        }
        for (const { key } of changes) {
            if (key !== null && !claimedKeys.has(key)) void transport(key).read().then(row => claim(key, row)).catch(() => {});
        }
    }, { credentials, shouldContinue });
    void catchUp().catch(() => {});
    return () => { stopped = true; dispose(); };
}
