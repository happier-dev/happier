import type { ManagedControllerV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import type { MachineProvisionersListResultV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';

import type { ActionApprovalRegistration } from '@/components/approvals/actionApprovalContinuation';
import { readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { createManagedProvisionerClient, type ManagedProvisionerReadResult } from './managedProvisionerClient';

type Result = ManagedProvisionerReadResult<MachineProvisionersListResultV1>;
type ApprovalHandler = (approval: ActionApprovalRegistration) => void;
type Read = {
    promise: Promise<Result>;
    abort: AbortController;
    accountKey?: string;
    approval?: ActionApprovalRegistration;
};

export function isAccountProvisionerAvailabilityPending(result: Result): boolean {
    return result.kind === 'failed' && result.code === 'account_availability_not_loaded';
}

function createCatalogReads(owner: ServerAccountScopeLifetime, homeId: string) {
    const client = createManagedProvisionerClient(owner.scope, homeId);
    const consumers = new Map<() => void, ApprovalHandler | undefined>();
    const reads = new Map<'selected' | 'account', Read>();
    let revision = 0;
    let retirement: ReturnType<ServerAccountScopeLifetime['onRetire']> | undefined;
    let stopCredentialChanges: (() => void) | undefined;
    const clear = () => {
        for (const read of reads.values()) read.abort.abort();
        reads.clear();
    };
    const refresh = () => {
        clear();
        revision++;
        for (const notify of consumers.keys()) notify();
    };
    return {
        getRevision: () => revision,
        subscribe(notify: () => void, onApprovalPending?: ApprovalHandler) {
            if (!owner.isCurrent()) return () => {};
            if (consumers.size === 0) {
                retirement = owner.onRetire(clear);
                // A credential re-read also withdraws the catalog when the next binding
                // resolves to the same Account and credential material.
                stopCredentialChanges = subscribeHomeCredentialChange(event => {
                    if (areServerProfileIdentifiersEquivalent(event.serverId, owner.scope.serverId)) refresh();
                });
            }
            consumers.set(notify, onApprovalPending);
            if (onApprovalPending) {
                for (const read of reads.values()) if (read.approval) {
                    onApprovalPending(read.approval);
                    read.approval = undefined;
                }
            }
            return () => {
                consumers.delete(notify);
                if (consumers.size > 0) return;
                clear();
                retirement?.dispose();
                retirement = undefined;
                stopCredentialChanges?.();
                stopCredentialChanges = undefined;
            };
        },
        refresh,
        clearAccountRead() {
            reads.get('account')?.abort.abort();
            reads.delete('account');
        },
        read(kind: 'selected' | 'account', namedController?: ManagedControllerV1, contribution?: PluginContributionIdentityV1,
            accountKey?: string): Promise<Result> {
            if (!owner.isCurrent()) return Promise.resolve({ kind: 'failed', code: 'aborted' });
            const existing = reads.get(kind);
            if (existing && existing.accountKey === accountKey) return existing.promise;
            existing?.abort.abort();
            const abort = new AbortController();
            const { signal } = abort;
            const read: Read = { accountKey, abort, promise: client.read('machines.provisioners.list', {
                homeId, ...(namedController ? { controller: namedController } : {}), ...(contribution ? { contribution } : {}),
            }, { signal, onApprovalPending: approval => {
                if (signal.aborted) return;
                const handler = [...consumers.values()].find(callback => callback !== undefined);
                if (handler) handler(approval);
                else read.approval = approval;
            } }).catch(() => ({ kind: 'failed' as const, code: 'unavailable' })).then(result => {
                if (reads.get(kind) === read && isAccountProvisionerAvailabilityPending(result)) reads.delete(kind);
                return result;
            }) };
            reads.set(kind, read);
            return read.promise;
        },
    };
}

const catalogs = new WeakMap<ServerAccountScopeLifetime, Map<string, ReturnType<typeof createCatalogReads>>>();

/** Share declarations amongst live readers of one exact Home, credential and controller. */
export function managedProvisionerCatalogReads(binding: ServerAccountScopeLifetime, homeId: string, key: string) {
    const owner = readServerAccountScopeOwnerLifetime(binding);
    let entries = catalogs.get(owner);
    if (!entries) { entries = new Map(); catalogs.set(owner, entries); }
    let entry = entries.get(key);
    if (!entry) { entry = createCatalogReads(owner, homeId); entries.set(key, entry); }
    return entry;
}
