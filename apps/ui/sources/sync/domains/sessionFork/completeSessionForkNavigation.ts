import { readForkInitialPromptV1, writeForkInitialPromptV1 } from '@/sync/domains/sessionFork/forkInitialPromptV1';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { Metadata } from '@happier-dev/session-core/state';
import { storage } from '@/sync/domains/state/storage';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { writeExistingSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { sync } from '@/sync/sync';
import { requireLocalSessionVisibleForRoute } from '@/sync/runtime/orchestration/serverScopedRpc/localSessionRouteReadiness';
import { hydrateComposerDraftReferencesFromMessage } from '@/components/sessions/composer/composerScopeAdapters';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { FIRST_PROMPT_FORK_STRATEGY } from '@happier-dev/protocol/sessions/metadata/sessionForkV1';

type ForkNavigationOptions = Readonly<{ serverId?: string }>;

export type CompleteSessionForkNavigationParams = Readonly<{
    childSessionId: string;
    parentSessionId: string;
    serverId?: string | null;
    navigate: (childSessionId: string, options?: ForkNavigationOptions) => void | Promise<void>;
    restoredDraftText?: string | null;
    sourceMessageId?: string | null;
    writeForkInitialPrompt?: boolean;
}>;

function normalizeServerId(value: string | null | undefined): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function normalizeRestoredDraftText(value: string | null | undefined): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

function isExpectedForkChild(session: Session, parentSessionId: string): boolean {
    const metadata = readSessionOwnerMetadataView(session);
    if (!metadata || typeof metadata !== 'object') return false;
    const fork = (metadata as Record<string, unknown>).forkV1;
    if (!fork || typeof fork !== 'object' || Array.isArray(fork)) return false;
    const forkRecord = fork as Record<string, unknown>;
    return forkRecord.v === 1 && forkRecord.parentSessionId === parentSessionId;
}

function writeRestoredDraft(input: Readonly<{ childSessionId: string; parentSessionId: string; restoredDraftText: string;
    sourceMessageId?: string | null; serverId?: string | null }>): void {
    try {
        const activeScope = getActiveServerAccountScope();
        if (!activeScope) return;
        const source = input.sourceMessageId
            ? storage.getState().sessionMessages[input.parentSessionId]?.messagesById[input.sourceMessageId] : null;
        const draft = hydrateComposerDraftReferencesFromMessage({ text: input.restoredDraftText,
            meta: source?.kind === 'user-text' ? source.meta : undefined });
        writeExistingSessionDraft({
            scope: {
                serverId: normalizeServerId(input.serverId) ?? activeScope.serverId,
                accountId: activeScope.accountId,
            },
            sessionId: input.childSessionId,
            patch: { text: draft.text, mentions: draft.mentions.map(mention => StrictJsonValueSchema.parse(mention)),
                attachments: draft.attachments },
            materializationIntent: 'seeded',
        });
    } catch {
        // The composer draft is local-only and must not make an otherwise valid fork unusable.
    }
}

async function writeForkInitialPromptMetadata(params: Readonly<{
    childSessionId: string;
    restoredDraftText: string;
    sourceMessageId?: string | null;
    serverId?: string | null;
}>): Promise<void> {
    const serverId = normalizeServerId(params.serverId);
    await sync.patchSessionMetadataWithRetry(
        params.childSessionId,
        (metadata) =>
            writeForkInitialPromptV1({
                metadata: metadata as Metadata,
                text: params.restoredDraftText,
                createdAtMs: Date.now(),
                sourceMessageId: params.sourceMessageId,
            }),
        serverId ? { serverId } : undefined,
    );
}

export async function completeSessionForkNavigation(
    params: CompleteSessionForkNavigationParams,
): Promise<void> {
    const serverId = normalizeServerId(params.serverId);
    const child = await requireLocalSessionVisibleForRoute({
        sessionId: params.childSessionId,
        serverId,
        getStoredSession: (sessionId) => storage.getState().sessions[sessionId] ?? null,
        ensureSessionVisibleForMessageRoute: sync.ensureSessionVisibleForMessageRoute,
        isLocalSessionReady: (session) => isExpectedForkChild(session, params.parentSessionId),
    });
    const metadata = readSessionOwnerMetadataView(child);
    const firstPrompt = metadata?.forkV1?.strategy === FIRST_PROMPT_FORK_STRATEGY;
    const ownerPrompt = firstPrompt ? readForkInitialPromptV1(metadata) : null;
    const restoredDraftText = firstPrompt ? ownerPrompt?.text : normalizeRestoredDraftText(params.restoredDraftText);
    // A wrong or still-unhydrated child must never receive the parent's draft.
    // Keep this immediately before navigation, after the canonical route owner
    // proved the expected child and without a fork-specific polling loop.
    if (restoredDraftText) writeRestoredDraft({ ...params, restoredDraftText,
        sourceMessageId: firstPrompt ? ownerPrompt?.sourceMessageId : params.sourceMessageId });
    await params.navigate(
        params.childSessionId,
        serverId ? { serverId } : undefined,
    );

    if (!firstPrompt && restoredDraftText && params.writeForkInitialPrompt === true) {
        await writeForkInitialPromptMetadata({
            childSessionId: params.childSessionId,
            restoredDraftText,
            sourceMessageId: params.sourceMessageId,
            serverId,
        });
    }
}
