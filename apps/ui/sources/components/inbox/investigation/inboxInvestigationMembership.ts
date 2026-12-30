import { z } from 'zod';

import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createPersistentUiState, usePersistentUiStateValue } from '@/sync/domains/state/persistentUiState';

const membershipsSchema = z.array(z.strictObject({ sessionId: z.string().min(1), itemKeys: z.array(z.string().min(1)).min(1) }));
export type InboxInvestigationMembership = Readonly<{ sessionId: string; itemKeys: readonly string[] }>;
const empty: readonly InboxInvestigationMembership[] = [];
const memberships = createPersistentUiState<readonly InboxInvestigationMembership[]>('inbox-investigations-v1', value => {
    const parsed = membershipsSchema.safeParse(value);
    return parsed.success ? parsed.data : empty;
});

/** A device-local index into the launched Session. The Session still owns all work and results. */
export function registerInboxInvestigation(scope: ServerAccountScope, sessionId: string, itemKeys: readonly string[]): void {
    const key = serverAccountScopeKeySuffix(scope);
    const current = memberships.read(key) ?? empty;
    if (current.some(entry => entry.sessionId === sessionId)) return;
    memberships.set(key, [...current, { sessionId, itemKeys: [...new Set(itemKeys)] }]);
}

export function forgetInboxInvestigation(scope: ServerAccountScope, sessionId: string): void {
    const key = serverAccountScopeKeySuffix(scope);
    const current = memberships.read(key) ?? empty;
    const remaining = current.filter(entry => entry.sessionId !== sessionId);
    if (remaining.length === current.length) return;
    if (remaining.length === 0) memberships.remove(key);
    else memberships.set(key, remaining);
}

export function useInboxInvestigationMemberships(scope: ServerAccountScope | null): readonly InboxInvestigationMembership[] {
    return usePersistentUiStateValue(memberships, scope ? serverAccountScopeKeySuffix(scope) : null) ?? empty;
}
