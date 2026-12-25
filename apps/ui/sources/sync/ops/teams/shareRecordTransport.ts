import { itemShareRecordUnavailableV1, type ItemShareRecordHost } from '@happier-dev/protocol/actions/executor/itemShares';
import { projectSourceOwnerShareIdV1 } from '@happier-dev/protocol/artifacts/artifactProjectSourceV1';
import type { ProjectSourceOwnerV1 } from '@happier-dev/protocol/projects/sources/projectSourceIdentityV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { admitItemRecipientsV1, buildItemSharesKvKeyV1, createItemShareStoreV1, setItemShareAudiencesV1, type ItemRecipientAdmissionV1,
    type ItemShareAudienceV1, type ItemShareChangeV1, type ItemShareKindV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';

import { classifyAccountStorageReadFailure } from '@/sync/encryption/accountStorageReadFailure';
import { resolveAccountStorageContext } from '@/sync/encryption/accountStorageContext';
import { createAccountKvJsonTransport, type AccountKvJsonTransport } from '@/sync/ops/account/accountKvJsonTransport';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readTokenAccountId } from '@/utils/auth/parseToken';
import { captureLazyActionAccountContext, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

export type ShareRecordAccount = Pick<LazyActionAccountContext, 'accountLifetime' | 'credentials' | 'request' | 'resolveAccountEncryption'>;

/** One of the person's own share records, for the captured Home and Account only, with that Account's own keys: the App may show
 * another Home at the moment. A Plain Account keeps none. */
export async function openShareRecordTransport(account: ShareRecordAccount, key: string, signal?: AbortSignal,
): Promise<Readonly<{ mode: 'plain' | 'needs_key' }> | Readonly<{ mode: 'e2ee'; transport: AccountKvJsonTransport }>> {
    const { credentials, accountLifetime } = account;
    const request: ShareRecordAccount['request'] = (path, init, options) => account.request(path, { ...init, signal }, options);
    let encryption: Awaited<ReturnType<typeof account.resolveAccountEncryption>>['encryption'];
    try {
        ({ encryption } = await account.resolveAccountEncryption(signal));
        const storage = await resolveAccountStorageContext(credentials, { request, usage: 'identity', acceptsRotatedContentRoot: true, encryption });
        if (storage.mode === 'plain') return { mode: 'plain' };
    } catch (error) {
        if (classifyAccountStorageReadFailure(error, signal) === 'encryption-material-unavailable') return { mode: 'needs_key' };
        throw error;
    }
    return { mode: 'e2ee', transport: createAccountKvJsonTransport({ credentials, key, request, encryption,
        shouldContinue: () => !signal?.aborted && accountLifetime.isCurrent() }) };
}

/** Whom the person chose for their items of one kind. */
export async function openItemShareRecord(account: ShareRecordAccount, itemKind: ItemShareKindV1, signal?: AbortSignal): Promise<ItemShareRecordHost> {
    const record = await openShareRecordTransport(account, buildItemSharesKvKeyV1(itemKind), signal);
    return record.mode === 'e2ee' ? { mode: 'e2ee', accountId: readTokenAccountId(account.credentials) ?? null, store: createItemShareStoreV1(itemKind, record.transport) } : record;
}

async function withItemShareRecord<T>(scope: ServerAccountScope, itemKind: ItemShareKindV1, signal: AbortSignal | undefined,
    use: (host: ItemShareRecordHost) => Promise<T>): Promise<T> {
    const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
    try { return await use(await openItemShareRecord(account, itemKind, signal)); }
    finally { account.dispose(); }
}

/** One read for a whole delivery pass. Null when this device can't read the record; an Account without one names nobody. */
export async function readItemShareAdmissionsIfReadable(scope: ServerAccountScope, itemKind: ItemShareKindV1, signal?: AbortSignal,
): Promise<((id: string) => ItemRecipientAdmissionV1) | null> {
    return await withItemShareRecord(scope, itemKind, signal, async host => {
        if (host.mode === 'needs_key') return null;
        const document = host.mode === 'e2ee' ? await host.store.read() : null;
        return (id: string) => admitItemRecipientsV1(document, id);
    }).catch(() => null);
}

/** The same read where a record this device can't read simply admits nobody, so a later pass or device delivers. */
export async function readItemShareAdmissions(scope: ServerAccountScope, itemKind: ItemShareKindV1, signal?: AbortSignal,
): Promise<(id: string) => ItemRecipientAdmissionV1> {
    return await readItemShareAdmissionsIfReadable(scope, itemKind, signal) ?? (() => () => false);
}

/** Whose Project it is, asked before its content goes to somebody nobody pressed for: the person's own record first, or
 * else what the Home says. A record that can't be read may hold an entry, so then nothing is shared. */
export async function readRecordedProjectOwner(scope: ServerAccountScope, project: Readonly<{ id: string; owner: ProjectSourceOwnerV1 }>): Promise<ProjectSourceOwnerV1> {
    const { id, owner } = project;
    if (owner.kind === 'account' && owner.accountId === scope.accountId) return owner;
    const admissions = await readItemShareAdmissionsIfReadable(scope, 'artifact');
    if (!admissions) throw createActionExecuteFailureError(itemShareRecordUnavailableV1());
    const recorded = admissions(projectSourceOwnerShareIdV1(id));
    // No Account has an empty id, so only a Team admits one.
    return recorded(scope.accountId) && !recorded('') ? { kind: 'account', accountId: scope.accountId } : owner;
}

/** Whether the person's record names this item, and exactly this audience when one is given. True also where no record is kept or this device can't read it: then there is nothing to add here. */
export async function isItemShareRecorded(scope: ServerAccountScope, itemKind: ItemShareKindV1, id: string, audience?: ItemShareAudienceV1): Promise<boolean> {
    return await withItemShareRecord(scope, itemKind, undefined, async host => {
        if (host.mode !== 'e2ee') return true;
        const document = await host.store.read();
        return audience ? sameStrictJsonValue(document, setItemShareAudiencesV1(document, [{ id, audience }])) : document.items.some(item => item.id === id);
    }).catch(() => true);
}

/** Records an audience the person saw and confirmed, or says that the record can't be read or saved. */
export async function recordItemShare(scope: ServerAccountScope, itemKind: ItemShareKindV1, change: ItemShareChangeV1, signal?: AbortSignal): Promise<void> {
    await withItemShareRecord(scope, itemKind, signal, async host => { if (host.mode === 'e2ee') await host.store.set([change]); })
        .catch(() => { throw createActionExecuteFailureError(itemShareRecordUnavailableV1()); });
}
