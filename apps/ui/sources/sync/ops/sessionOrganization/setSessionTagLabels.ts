import { SessionOrganizationBatchResponseV1Schema, type SessionOrganizationBatchResponseV1 } from '@happier-dev/protocol/sessions/organization/batch';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import {
    buildSessionOrganizationServerKey,
    normalizeSessionTagLabels,
    readSessionOrganizationTagLabel,
    type UiSessionOrganizationTag,
} from '@/sync/domains/session/organization';

import { fetchAndApplySessionOrganizationSnapshot } from './fetchSessionOrganizationSnapshot';
import { createSessionOrganizationTagWithLabel, type SessionTagActionExecute } from './upsertSessionTag';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createFrontDoorActionExecute, requireActionSuccess } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { parseToken } from '@/utils/auth/parseToken';

import { sessionOrganizationStoreFor } from './sessionOrganizationAccountStore';

const executeTagAction = createFrontDoorActionExecute();

function findTagByLabel(tags: readonly UiSessionOrganizationTag[], label: string): UiSessionOrganizationTag | null {
    return tags.find((tag) => readSessionOrganizationTagLabel(tag) === label) ?? null;
}

/** `set` replaces the visible labels; `add` and `remove` change only the named ones on the Home. */
export type SessionTagLabelMode = 'set' | 'add' | 'remove';

/**
 * Resolves the labels once for one Home, then writes one tag batch for every named Session. Each mode
 * is one request that means the same thing for every Session: `add` and `remove` are deltas, and
 * `set` adds the named labels and removes every other visible label, leaving unlabelled (private)
 * assignments alone.
 */
export async function setSessionTagLabels(params: Readonly<{
    credentials: AuthCredentials;
    serverId: string;
    serverUrl?: string;
    sessionIds: readonly string[];
    tags: readonly string[];
    mode?: SessionTagLabelMode;
    executeAction?: SessionTagActionExecute;
}>): Promise<SessionOrganizationBatchResponseV1> {
    const mode = params.mode ?? 'set';
    const expectedAccountId = parseToken(params.credentials.token);
    const account = await captureLazyActionAccountContext(params.serverId);
    try {
        account.assertCurrent();
        if (account.accountId !== expectedAccountId) throw new Error('action_account_scope_changed');
        const context = { surface: 'ui' as const, authority: 'present_user' as const,
            actionCaller: { kind: 'host' as const }, serverId: account.serverId, expectedAccountId };
        const labels = normalizeSessionTagLabels(params.tags);
        const held = sessionOrganizationStoreFor(account).sessionOrganizationTagsByTagKey;
        let currentTags = Object.entries(held).flatMap(([key, tag]) =>
            tag.archivedAt === null && key === buildSessionOrganizationServerKey(account.serverId, tag.tagId) ? [tag] : []);
        // Replacing every visible label needs the complete catalog. Deltas only need the labels they address.
        if (mode === 'set' || labels.some(label => !findTagByLabel(currentTags, label))) {
            let received = false;
            const snapshot = await fetchAndApplySessionOrganizationSnapshot({
                credentials: account.credentials,
                serverId: account.serverId,
                requestAtEndpoint: account.request,
                shouldContinue: account.accountLifetime.isCurrent,
                onSnapshotReceived: () => { received = true; },
                request: { includeFolders: false, includeTags: true, includeLabels: false },
            });
            account.assertCurrent();
            if (!received || !snapshot) throw new Error('Session organization is unavailable');
            currentTags = snapshot.tags.filter(tag => tag.archivedAt === null);
        }

        const usedIds = new Set(currentTags.map((tag) => tag.tagId));
        const resolvedTags: UiSessionOrganizationTag[] = [];

        for (const label of labels) {
            const existing = findTagByLabel([...currentTags, ...resolvedTags], label);
            if (existing) {
                resolvedTags.push(existing);
                continue;
            }
            // Removing a label the Home does not have changes nothing.
            if (mode === 'remove') continue;
            account.assertCurrent();
            const created = await createSessionOrganizationTagWithLabel({ credentials: account.credentials,
                serverId: account.serverId, label, usedIds, executeAction: params.executeAction });
            account.assertCurrent();
            usedIds.add(created.tagId);
            resolvedTags.push(created);
        }

        account.assertCurrent();
        const resolvedIds = resolvedTags.map(tag => tag.tagId);
        const retainedIds = new Set(resolvedIds);
        // Deltas leave every other assignment to the server, so a concurrent edit is never overwritten.
        // Removing a visible label a Session does not carry changes nothing for that Session.
        const addTagIds = mode === 'remove' ? [] : resolvedIds;
        const removeTagIds = mode === 'remove' ? resolvedIds : mode === 'add' ? []
            : currentTags.filter(tag => readSessionOrganizationTagLabel(tag) !== null && !retainedIds.has(tag.tagId)).map(tag => tag.tagId);
        const input = {
            sessionIds: [...params.sessionIds],
            addTagIds,
            removeTagIds,
        };
        const assigned = params.executeAction ? await params.executeAction('session.tags.set', input)
            : await executeTagAction('session.tags.set', input, context);
        requireActionSuccess(assigned);
        return SessionOrganizationBatchResponseV1Schema.parse(assigned.result);
    } finally { account.dispose(); }
}
