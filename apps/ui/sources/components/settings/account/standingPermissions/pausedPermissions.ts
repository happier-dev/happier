import * as React from 'react';
import type { BrokerPermissionListAnswerV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import { loadAppConfig } from '@/sync/runtime/appConfig';
import { useAccountEncryptionModeRevision } from '../useAccountEncryptionMode';
import type { SavedSignIns } from './savedSignInNames';

export type StandingPermission = BrokerPermissionListAnswerV1['permissions'][number];
type Reading = Readonly<{ kind: 'ready'; permissions: readonly StandingPermission[] } | { kind: 'unavailable' }>;
type Held = { revision: number | null; reading: Reading | null; listeners: Set<() => void> };

const NOTHING_PAUSED: Reading = { kind: 'ready', permissions: [] };
// One answer per signed-in Account. A switched key withdraws the Account's mode, which reads it again.
const heldByLifetime = new WeakMap<ServerAccountScopeLifetime, Held>();

function hold(lifetime: ServerAccountScopeLifetime): Held {
    const held = heldByLifetime.get(lifetime) ?? { revision: null, reading: null, listeners: new Set() };
    heldByLifetime.set(lifetime, held);
    return held;
}

/** One use of the signed-in Account, outside a mounted Action. */
export async function withAccount<T>(lifetime: ServerAccountScopeLifetime, use: (account: Parameters<
    typeof import('@/sync/ops/account/brokerSignerChange').readPausedBrokerPermissions>[0]) => Promise<T>): Promise<T> {
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const account = await captureLazyActionAccountContext(lifetime.scope.serverId, undefined, undefined, lifetime.scope);
    try { return await use(account); } finally { account.dispose(); }
}

async function readPaused(lifetime: ServerAccountScopeLifetime): Promise<Reading> {
    try {
        return await withAccount(lifetime, async account => {
            const [{ bindUiBrokerAccount }, { readPausedBrokerPermissions }] = await Promise.all([
                import('@/sync/ops/connectedAccounts/connectedAccountBroker'), import('@/sync/ops/account/brokerSignerChange')]);
            if (bindUiBrokerAccount(account).kind !== 'bound') return NOTHING_PAUSED;
            return { kind: 'ready', permissions: await readPausedBrokerPermissions(account) };
        });
    } catch (error) {
        // A device that never kept this Account's key has nothing of its own to allow.
        return parseActionExecuteFailure(error)?.errorCode === 'broker_signer_unavailable' ? NOTHING_PAUSED : { kind: 'unavailable' };
    }
}

async function read(lifetime: ServerAccountScopeLifetime, revision: number): Promise<void> {
    const held = hold(lifetime);
    held.revision = revision;
    const reading = await readPaused(lifetime);
    if (held.revision !== revision || !lifetime.isCurrent()) return;
    held.reading = reading;
    for (const listener of held.listeners) listener();
}

export type AllowAgainResult = 'allowed' | 'gone' | 'failed';
export type PausedPermissions = Readonly<{
    reading: Reading | null;
    retry: () => Promise<void>;
    allow: (permissionDigests: readonly string[]) => Promise<AllowAgainResult>;
}>;

/** What the last change of the Account's key paused. Undefined `lifetime` follows the Account in view. */
export function usePausedPermissions(lifetimeInput?: ServerAccountScopeLifetime | null): PausedPermissions {
    const active = useActiveServerAccountScopeLifetime(lifetimeInput === undefined);
    const wanted = lifetimeInput === undefined ? active : lifetimeInput;
    const lifetime = wanted && loadAppConfig().happierCloudBrokerPin ? wanted : null;
    const revision = useAccountEncryptionModeRevision(lifetime?.scope.serverId);
    const subscribe = React.useCallback((listener: () => void) => {
        if (!lifetime) return () => {};
        const { listeners } = hold(lifetime);
        listeners.add(listener);
        return () => { listeners.delete(listener); };
    }, [lifetime]);
    const getReading = React.useCallback(() => lifetime ? heldByLifetime.get(lifetime)?.reading ?? null : null, [lifetime]);
    const reading = React.useSyncExternalStore(subscribe, getReading, getReading);
    React.useEffect(() => {
        if (lifetime && hold(lifetime).revision !== revision) void read(lifetime, revision);
    }, [lifetime, revision]);
    return React.useMemo(() => {
        const retry = async () => { if (lifetime) await read(lifetime, revision); };
        return { reading, retry, allow: async permissionDigests => {
            if (!lifetime) return 'failed';
            try {
                const { allowPausedBrokerPermissions } = await import('@/sync/ops/account/brokerSignerChange');
                const working = await withAccount(lifetime, account => allowPausedBrokerPermissions(account, permissionDigests));
                await retry();
                return permissionDigests.every(digest => working.includes(digest)) ? 'allowed' : 'gone';
            } catch { return 'failed'; }
        } };
    }, [lifetime, reading, revision]);
}

/** The last change of the key is still on its way to the private service. Asked after the paused list, whose read delivers it. */
export function useWaitingKeyChange(lifetime: ServerAccountScopeLifetime | null, reading: Reading | null): boolean {
    const [waiting, setWaiting] = React.useState<Readonly<{ lifetime: ServerAccountScopeLifetime; undelivered: boolean }> | null>(null);
    React.useEffect(() => {
        if (!lifetime || !reading) return;
        let current = true;
        void withAccount(lifetime, async account => {
            const { fetchAccountEncryptionCurrentness } = await import('@/sync/api/account/apiAccountEncryptionMode');
            const { brokerSignerChangeUndelivered } = await fetchAccountEncryptionCurrentness(account.credentials, { request: account.request });
            if (current) setWaiting({ lifetime, undelivered: brokerSignerChangeUndelivered === true });
        }).catch(() => {});
        return () => { current = false; };
    }, [lifetime, reading]);
    return waiting !== null && waiting.lifetime === lifetime && waiting.undelivered;
}

const NO_SIGN_INS: SavedSignIns = new Map();
/** The names of the sign-ins paused permissions use; read only while there are any. */
export function useSavedSignIns(lifetime: ServerAccountScopeLifetime | null, permissions: readonly StandingPermission[]): SavedSignIns {
    const [signIns, setSignIns] = React.useState(NO_SIGN_INS);
    React.useEffect(() => {
        if (!lifetime || permissions.length === 0) return;
        let current = true;
        void withAccount(lifetime, async account => {
            const { readSavedSignIns } = await import('./savedSignInNames');
            const read = await readSavedSignIns(account);
            if (current) setSignIns(read);
        }).catch(() => {});
        return () => { current = false; };
    }, [lifetime, permissions]);
    return signIns;
}

const NO_PERMISSIONS: readonly StandingPermission[] = [];
export function readPausedList({ reading }: Pick<PausedPermissions, 'reading'>): readonly StandingPermission[] {
    return reading?.kind === 'ready' ? reading.permissions : NO_PERMISSIONS;
}

/** The trigger a standing permission starts, when it belongs to one. */
export function readPermissionTrigger({ permission: { subject } }: StandingPermission): Readonly<{ automationId: string; triggerId: string }> | null {
    return subject.kind === 'schedule' ? subject : subject.kind === 'event' ? subject.trigger ?? null : null;
}

/** Refresh a displayed permission after a newly approved rule has superseded it. */
export function refreshPausedTriggerPermission(lifetime: ServerAccountScopeLifetime, triggerId: string): void {
    const held = heldByLifetime.get(lifetime);
    if (!held || held.revision === null || held.reading?.kind !== 'ready') return;
    if (held.reading.permissions.some(permission => readPermissionTrigger(permission)?.triggerId === triggerId)) {
        void read(lifetime, held.revision);
    }
}

/** The triggers that can't start until the person allows them again. */
export function usePausedTriggerIds(lifetime?: ServerAccountScopeLifetime | null): ReadonlySet<string> {
    const permissions = readPausedList(usePausedPermissions(lifetime));
    return React.useMemo(() => new Set(permissions.flatMap(permission => readPermissionTrigger(permission)?.triggerId ?? [])), [permissions]);
}
