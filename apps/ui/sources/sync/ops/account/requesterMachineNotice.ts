import {
    REQUESTER_MACHINE_NOTICE_PREFIX,
    claimPendingRequesterMachineNotice,
    recordRequesterMachineAccountNames,
    recordRequesterMachineNotice,
    requesterMachineNoticeKey,
    wasToldOfRequesterMachineUse,
} from '@happier-dev/protocol/machines/managed/requesterMachineNotice';
import { connectedEntitySubjectKeyV1, projectConnectedPresentationLabelsV1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import { sameQualifiedConnectedAccountRef, type QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { projectAccountEncryptionIdentity } from '@happier-dev/sync-client';

import { Modal } from '@/modal';
import { readConnectedMetadataProfileInContext } from '@/sync/api/account/apiConnectedMetadataCatalog';
import { nameQualifiedConnectedAccounts, resolveProjectedConnectedAccountServiceKeys } from '@/sync/domains/connectedServices/qualifiedConnectedAccountServiceOptions';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { getConnectedMetadataCatalog } from '@/sync/store/settings/connectedMetadataCatalogSnapshot';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { storage } from '@/sync/domains/state/storageStore';
import { t } from '@/text';
import { keepHyphenatedNameTogether, readDisplayedMachineName } from '@/utils/sessions/machineDisplayNames';
import { presentRequesterMachineNotice, requesterMachineNoticeTellsSignIn } from '@/components/machines/managed/requesterDisclosureNotice';
import { kvList } from '@/sync/api/account/apiKv';
import { subscribeAccountEncryptionModeCacheInvalidation } from '@/sync/api/account/apiAccountEncryptionMode';
import { subscribeKvPrefixChanges } from '@/sync/engine/socket/kvUpdateDispatcher';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createAccountKvJsonTransport, openUiAccountKvJsonRow, resolveUiAccountKvJsonReadContext } from './accountKvJsonTransport';

const REQUESTER_MACHINE_NOTICE_PAGE_LIMIT = 100;

type NoticeAccount = Pick<LazyActionAccountContext,
    'serverId' | 'serverIdentityId' | 'credentials' | 'request' | 'accountLifetime' | 'resolveAccountEncryption'>
    & Partial<Pick<LazyActionAccountContext, 'readBorrowedAccountEncryptionCurrentness'>>;

/** The admitted Action proceeds independently of the notice. */
export function tellRequesterMachineUseOnce(
    account: NoticeAccount, serverIdentityId: string, machineId: string, sendsSignIn = true,
): void {
    void (async () => {
        const shouldContinue = account.accountLifetime.isCurrent;
        const { encryption } = await account.resolveAccountEncryption();
        const { compareAndSet } = createAccountKvJsonTransport({
            credentials: account.credentials, request: account.request, shouldContinue, encryption, key: requesterMachineNoticeKey(machineId),
        });
        if (await recordRequesterMachineNotice(compareAndSet, { sendsSignIn }) && shouldContinue()) {
            presentRequesterMachineNotice({ serverId: account.serverId, serverIdentityId, machineId, sendsSignIn });
        }
    })().catch(() => { /* The next use can claim an unwritten notice. */ });
}

/** Tell of the additional accounts before lending them to another person's Machine. */
export async function tellRequesterMachineAccountNames(
    account: NoticeAccount, serverIdentityId: string, machineId: string, accountNames: readonly string[], signal?: AbortSignal,
    purpose?: 'schedule',
): Promise<boolean> {
    const shouldContinue = () => !signal?.aborted && account.accountLifetime.isCurrent();
    const { encryption } = await account.resolveAccountEncryption(signal);
    const { read, compareAndSet } = createAccountKvJsonTransport({
        credentials: account.credentials, request: account.request, shouldContinue, encryption, key: requesterMachineNoticeKey(machineId),
    });
    const row = await read();
    const names = await recordRequesterMachineAccountNames(compareAndSet, row, accountNames);
    if (names === null || !shouldContinue()) return false;
    if (names.length) presentRequesterMachineNotice({
        serverId: account.serverId, serverIdentityId, machineId, accountNames: [...new Set(accountNames)], purpose,
    });
    return true;
}

/** A schedule's fixed read uses the name of the exact account in the requester's approval. */
export async function tellRequesterMachineScheduleAccount(
    account: LazyActionAccountContext, serverIdentityId: string, machineId: string, ref: QualifiedConnectedAccountRef, signal?: AbortSignal,
): Promise<boolean> {
    const scope = account.accountLifetime.scope;
    const { profile, profileScope } = storage.getState();
    const accounts = (profile.id === account.accountId && areServerAccountScopesEqual(profileScope, scope)
        && profile.connectedAccountsV4.some(entry => sameQualifiedConnectedAccountRef(entry.ref, ref)))
        ? profile.connectedAccountsV4 : (await readConnectedMetadataProfileInContext(account)).connectedAccountsV4;
    const { presentation } = getConnectedMetadataCatalog(scope);
    const names = nameQualifiedConnectedAccounts({
        accounts, supportedServiceIds: resolveProjectedConnectedAccountServiceKeys(accounts.map(entry => entry.ref)),
        labelsByKey: presentation.status === 'ready' || presentation.status === 'partial'
            ? projectConnectedPresentationLabelsV1(presentation) : null,
    });
    const name = names.get(connectedEntitySubjectKeyV1({ kind: 'account', account: ref }));
    return name ? tellRequesterMachineAccountNames(account, serverIdentityId, machineId, [name.inlineLabel ?? name.primaryLabel], signal, 'schedule') : false;
}

/** Decide whether the start keeps the sign-in here, or ask before its first delivery. */
export async function discloseFirstRequesterMachineUse(account: NoticeAccount, params: Readonly<{
    serverId: string; machineId: string; owner: string; canRestrict(): Promise<boolean>; startsScoped: boolean;
    fullAccess: boolean; signal?: AbortSignal;
}>): Promise<'without_sign_in' | 'told' | 'continue' | 'restrict' | 'dismissed'> {
    // An encrypted Full start is scoped to the Session and also brings the sign-in made for that Machine.
    const scopedAccount = params.startsScoped && params.fullAccess ? await account.resolveAccountEncryption(params.signal) : undefined;
    if (params.startsScoped && scopedAccount?.accountMode !== 'e2ee') return 'without_sign_in';
    const { encryption } = scopedAccount ?? await account.resolveAccountEncryption(params.signal);
    const transport = createAccountKvJsonTransport({ credentials: account.credentials, request: account.request,
        shouldContinue: account.accountLifetime.isCurrent, encryption, key: requesterMachineNoticeKey(params.machineId) });
    const row = await transport.read().catch(() => null);
    if (wasToldOfRequesterMachineUse(row?.value, true)) return 'told';
    const record = resolveServerScopedMachine(storage.getState(), params.serverId, params.machineId);
    const machine = keepHyphenatedNameTogether(readDisplayedMachineName(record) ?? params.machineId);
    // The buttons' callbacks set it; a plain annotation would narrow it to 'dismissed' at the read below.
    let answer = 'dismissed' as 'continue' | 'restrict' | 'dismissed';
    await Modal.alertAsync(
        params.startsScoped ? t('machines.sharing.accessClass.scopedStartTitle', { owner: params.owner })
            : t('machines.sharing.accessClass.firstUseTitle', { owner: params.owner }),
        params.startsScoped ? t('machines.sharing.accessClass.scopedStartBody', { owner: params.owner, machine, sendsSignIn: true })
            : t('machines.sharing.accessClass.firstUseBody', { owner: params.owner, machine }),
        [
            { text: t('common.cancel'), style: 'cancel' },
            ...((await params.canRestrict()) ? [{ text: t('machines.sharing.accessClass.firstUseRestrict'), onPress: () => { answer = 'restrict'; } }] : []),
            { text: t(params.startsScoped ? 'machines.sharing.accessClass.scopedStartContinue' : 'machines.sharing.accessClass.firstUseContinue'),
                onPress: () => { answer = 'continue'; } },
        ],
    );
    if (answer !== 'dismissed') await recordRequesterMachineNotice(transport.compareAndSet, { sendsSignIn: answer === 'continue' }).catch(() => false);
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
        const machineId = key.slice(REQUESTER_MACHINE_NOTICE_PREFIX.length);
        // Restricted since that use: the person is told that no sign-in is there, and a later use with one is news again.
        const sendsSignIn = requesterMachineNoticeTellsSignIn({ serverId, machineId });
        const claimed = await claimPendingRequesterMachineNotice(transport(key).compareAndSet, row, sendsSignIn);
        if (claimed) {
            if (sendsSignIn) claimedKeys.add(key);
            if (shouldContinue()) presentRequesterMachineNotice({ serverId, serverIdentityId, machineId });
        }
    };
    const catchUp = async () => {
        const context = await resolveUiAccountKvJsonReadContext(credentials, { request, readIdentity });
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
    let caughtUp = false;
    const run = (): void => {
        void catchUp().then(() => { caughtUp = true; }, () => {});
    };
    const disposeObservationAnnouncement = subscribeAccountEncryptionModeCacheInvalidation(event => {
        if (!caughtUp && event.reason === 'transport-withdrawal') run();
    }, serverId);
    const dispose = subscribeKvPrefixChanges(REQUESTER_MACHINE_NOTICE_PREFIX, changes => {
        if (changes.some(({ key }) => key === null)) {
            run();
            return;
        }
        for (const { key } of changes) if (key !== null && !claimedKeys.has(key)) {
            void transport(key).read().then(row => claim(key, row)).catch(() => { caughtUp = false; });
        }
    }, { credentials, shouldContinue });
    run();
    return () => { stopped = true; disposeObservationAnnouncement(); dispose(); };
}
