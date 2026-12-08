import type { RequesterWorkAttributionV1 } from '@/daemon/lifecycle/requesterWorkAttribution';
import { processOwnerKey, type HappierProcessRoot, type ProcessOwnerRef } from './types';

export type ProcessOwnerRequester = Readonly<{ accountId: string; displayName?: string }>;
export type ProcessOwnerRequesterContext = Readonly<{
    target: Omit<RequesterWorkAttributionV1, 'accountId'>;
    custodianAccountId: string;
    requesterIdentities?: ReadonlyMap<string, Readonly<{ accountId: string; displayName: string }>>;
}>;

export type ProcessOwnerRootSource = readonly HappierProcessRoot[] | Readonly<{
    byOwner: ReadonlyMap<string, readonly HappierProcessRoot[]>;
    requesterFor(owner: ProcessOwnerRef): ProcessOwnerRequester | null;
}>;

/** Projects admitted lifecycle attribution from this read's roots, never a second ownership store. */
export function resolveProcessOwnerRequester(
    owner: ProcessOwnerRef, roots: ProcessOwnerRootSource, context: ProcessOwnerRequesterContext,
): ProcessOwnerRequester | null {
    const key = processOwnerKey(owner);
    const matching = 'byOwner' in roots ? roots.byOwner.get(key) ?? []
        : roots.filter(root => processOwnerKey(root.owner) === key);
    if (matching.length === 0) return null;
    const current = matching.some(root => root.live) ? matching.filter(root => root.live) : matching;
    let stamps = current.flatMap(root => root.requesterWorkAttributionV1 ? [root.requesterWorkAttributionV1] : []);
    if (stamps.length === 0) {
        const sessionIds = new Set([owner, ...current.map(root => root.owner)]
            .flatMap(candidate => 'sessionId' in candidate && candidate.sessionId ? [candidate.sessionId] : []));
        if (sessionIds.size > 1) return null;
        const sessionId = [...sessionIds][0];
        if (sessionId && owner.kind !== 'session') {
            const session = { kind: 'session' as const, sessionId };
            return 'byOwner' in roots ? roots.requesterFor(session) : resolveProcessOwnerRequester(session, roots, context);
        }
        if (owner.kind !== 'happier' && owner.kind !== 'workspace_sync' && owner.kind !== 'browser_sidecar') return null;
        stamps = [{ ...context.target, accountId: context.custodianAccountId }];
    }
    const accountId = stamps[0]!.accountId;
    if (stamps.some(stamp => stamp.accountId !== accountId || stamp.serverId !== context.target.serverId
        || stamp.machineId !== context.target.machineId || stamp.installationId !== context.target.installationId)) return null;
    const identity = context.requesterIdentities?.get(accountId);
    return { accountId, ...(identity?.accountId === accountId ? { displayName: identity.displayName } : {}) };
}
