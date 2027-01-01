import { readForkInitialPromptV1 } from '@/sync/domains/sessionFork/forkInitialPromptV1';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionMetadataLayoutVersion } from '@/sync/domains/session/parsePlainSessionPayload';
import type { Session } from '@/sync/domains/state/storageTypes';
import { storage } from '@/sync/domains/state/storage';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readStoredSessionTranscriptForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import { getSessionDraftSnapshot, writeExistingSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { sync } from '@/sync/sync';
import { requireLocalSessionVisibleForRoute } from '@/sync/runtime/orchestration/serverScopedRpc/localSessionRouteReadiness';
import { hydrateComposerDraftReferencesFromMessage } from '@/components/sessions/composer/composerScopeAdapters';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { FIRST_PROMPT_FORK_STRATEGY } from '@happier-dev/protocol/sessions/metadata/sessionForkV1';
import type { SessionForkPoint } from '@happier-dev/protocol/sessions/fork';

type ForkNavigationOptions = Readonly<{ serverId?: string }>;

export type CompleteSessionForkNavigationParams = Readonly<{
    childSessionId: string;
    parentSessionId: string;
    serverId?: string | null;
    accountLifetime: ServerAccountScopeLifetime | null;
    navigate: (childSessionId: string, options?: ForkNavigationOptions) => void | Promise<void>;
    acknowledgedDraftFallback?: Readonly<{
        forkPoint: SessionForkPoint;
        text: string;
        sourceMessageId?: string | null;
        accountLifetime?: ServerAccountScopeLifetime;
    }>;
}>;

function normalizeServerId(value: string | null | undefined): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function isExpectedForkChild(session: Session, parentSessionId: string): boolean {
    const metadata = readSessionOwnerMetadataView(session);
    if (!metadata || typeof metadata !== 'object') return false;
    const fork = (metadata as Record<string, unknown>).forkV1;
    if (!fork || typeof fork !== 'object' || Array.isArray(fork)) return false;
    const forkRecord = fork as Record<string, unknown>;
    return forkRecord.v === 1 && forkRecord.parentSessionId === parentSessionId;
}

function writeRestoredDraft(input: Readonly<{ childSessionId: string; parentSessionId: string; text: string;
    sourceMessageId?: string | null; accountLifetime: ServerAccountScopeLifetime | null;
    sourceAccountLifetime?: ServerAccountScopeLifetime }>): void {
    try {
        const account = input.accountLifetime;
        if (!account?.isCurrent()) return;
        const scope = account.scope;
        const sourceAccount = input.sourceAccountLifetime;
        if (sourceAccount && sourceAccount !== account
            && (!areServerAccountScopesEqual(scope, sourceAccount.scope) || !sourceAccount.isCurrent())) return;
        if (getSessionDraftSnapshot(scope, { kind: 'session', sessionId: input.childSessionId })) return;
        const source = input.sourceMessageId
            ? readStoredSessionTranscriptForAddress(storage.getState(), {
                serverId: scope.serverId, sessionId: input.parentSessionId,
            })?.messagesById[input.sourceMessageId] : null;
        const draft = hydrateComposerDraftReferencesFromMessage({ text: input.text,
            meta: source?.kind === 'user-text' ? source.meta : undefined });
        writeExistingSessionDraft({
            scope,
            sessionId: input.childSessionId,
            patch: { text: draft.text, mentions: draft.mentions.map(mention => StrictJsonValueSchema.parse(mention)),
                attachments: draft.attachments },
            materializationIntent: 'seeded',
        });
    } catch {
        // The composer draft is local-only and must not make an otherwise valid fork unusable.
    }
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
    const ownerPrompt = readForkInitialPromptV1(metadata);
    const fallback = params.acknowledgedDraftFallback;
    // Historical current-layout forks own the seed even after it has been consumed.
    const draft = ownerPrompt ?? (fallback && metadata?.forkV1?.strategy !== FIRST_PROMPT_FORK_STRATEGY
        && (fallback.forkPoint.type === 'latest' || readSessionMetadataLayoutVersion(child.metadataLayoutVersion) === 0)
        ? fallback : null);
    // A wrong or still-unhydrated child must never receive the parent's draft.
    // Keep this immediately before navigation, after the canonical route owner
    // proved the expected child and without a fork-specific polling loop.
    if (draft?.text.trim()) {
        writeRestoredDraft({
            ...params,
            text: draft.text,
            sourceMessageId: draft.sourceMessageId,
            sourceAccountLifetime: draft === fallback ? fallback?.accountLifetime : undefined,
        });
    }
    await params.navigate(
        params.childSessionId,
        serverId ? { serverId } : undefined,
    );
}
