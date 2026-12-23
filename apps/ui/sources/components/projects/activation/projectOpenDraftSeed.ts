import { OpenProjectDraftSelectionV1Schema, type OpenProjectDraftSelectionV1 } from '@happier-dev/protocol/projects/openProjectDraftV1';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import {
    writeProjectOpenDraft,
    flushSessionDraftLocally,
    prepareLocalSessionDraftScope,
    type SessionDraftRepository,
} from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { randomUUID } from '@/platform/randomUUID';
import { areServerProfileIdentifiersEquivalent, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';

const freshlySeededProjectOpenDraftKeys = new Set<string>();
let accountDepartureSubscribed = false;

function seededDraftKey(scope: Pick<ServerAccountScope, 'serverId' | 'accountId'>, draftId: string): string {
    return `${resolveServerProfileScopeIdForIdentifier(scope.serverId)}:${scope.accountId}:${draftId}`;
}

function recordFreshlySeededProjectOpenDraft(scope: Pick<ServerAccountScope, 'serverId' | 'accountId'>, draftId: string): void {
    if (!accountDepartureSubscribed) {
        accountDepartureSubscribed = true;
        subscribeHomeCredentialChange((_event, { accountLeft }) => {
            if (accountLeft) freshlySeededProjectOpenDraftKeys.clear();
        });
    }
    if (freshlySeededProjectOpenDraftKeys.size >= 32) {
        const oldest = freshlySeededProjectOpenDraftKeys.values().next().value;
        if (oldest !== undefined) freshlySeededProjectOpenDraftKeys.delete(oldest);
    }
    freshlySeededProjectOpenDraftKeys.add(seededDraftKey(scope, draftId));
}

/** One-shot handoff marker so ProjectOpenScreen skips redundant remote draft hydration right after local seeding. */
export function consumeFreshlySeededProjectOpenDraft(scope: Pick<ServerAccountScope, 'serverId' | 'accountId'>, draftId: string): boolean {
    const key = seededDraftKey(scope, draftId);
    if (!freshlySeededProjectOpenDraftKeys.has(key)) return false;
    freshlySeededProjectOpenDraftKeys.delete(key);
    return true;
}

export type RetainedProjectOpenRoute = Readonly<{
    pathname: '/projects/open';
    params: Readonly<{ draftId: string; serverId: string }>;
}>;

/** Entrances retain choices in the incumbent repository; routing never executes Open. */
export async function seedAndOpenProjectDraft(params: Readonly<{
    selection: OpenProjectDraftSelectionV1;
    lifetime: ServerAccountScopeLifetime;
    navigate(route: RetainedProjectOpenRoute): void;
    repository?: Pick<SessionDraftRepository, 'writeProjectOpenDraft' | 'flushSessionDraftLocally'>
        & Partial<Pick<SessionDraftRepository, 'prepareLocalSessionDraftScope'>>;
    randomUUID?: () => string;
}>): Promise<boolean> {
    const parsed = OpenProjectDraftSelectionV1Schema.parse(params.selection);
    const source = parsed.source;
    const selection: OpenProjectDraftSelectionV1 = {
        ...parsed, serverId: resolveServerProfileScopeIdForIdentifier(parsed.serverId),
        ...(source && (source.kind === 'source' || source.kind === 'workspace') && source.checkout
            ? { source: { ...source, checkout: { ...source.checkout,
                serverId: resolveServerProfileScopeIdForIdentifier(source.checkout.serverId) } } } : {}),
        ...(parsed.editing?.checkout ? { editing: { ...parsed.editing, checkout: { ...parsed.editing.checkout,
            serverId: resolveServerProfileScopeIdForIdentifier(parsed.editing.checkout.serverId) } } } : {}),
    };
    if (!params.lifetime.isCurrent() || !areServerProfileIdentifiersEquivalent(params.lifetime.scope.serverId, selection.serverId)) return false;
    const draftId = (params.randomUUID ?? randomUUID)();
    const repository = params.repository ?? { writeProjectOpenDraft, flushSessionDraftLocally, prepareLocalSessionDraftScope };
    // Prepare browser storage custody before writing without paying a redundant pre-write flush.
    if (repository.prepareLocalSessionDraftScope) {
        await repository.prepareLocalSessionDraftScope(params.lifetime.scope);
    }
    if (!params.lifetime.isCurrent()) return false;
    repository.writeProjectOpenDraft({ scope: params.lifetime.scope, draftId, patch: { selection }, materializationIntent: 'seeded' });
    await repository.flushSessionDraftLocally({ scope: params.lifetime.scope, address: { kind: 'projectOpen', draftId } });
    if (!params.lifetime.isCurrent()) return false;
    if (!params.repository) {
        recordFreshlySeededProjectOpenDraft(params.lifetime.scope, draftId);
    }
    params.navigate({ pathname: '/projects/open', params: { draftId, serverId: selection.serverId } });
    return true;
}
