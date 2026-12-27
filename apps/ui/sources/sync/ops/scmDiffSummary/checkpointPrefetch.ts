import { isRecoveredHistoryTranscriptObservation, type Message } from '@happier-dev/session-core/messages';

import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { deriveTurnChangeSetsFromMessages } from '@/sync/domains/session/changes/derivation/deriveTurnChangeSetsFromMessages';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { Settings } from '@/sync/domains/settings/settings';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { resolveScmDiffSummarySettings } from '@/settings/scmDiffSummary/settings';
import { prefetchScmDiffSummary, readCompletedScmDiffSummaryCheckpointReceipt, retireScmDiffSummaryScope } from './generate';

/** Consume committed transcript changes; the prefetch operation owns eligibility and dedupe. */
export async function prefetchCompletedCheckpointMessages(params: Readonly<{
    session: Session;
    messages: readonly Message[];
    settings: Partial<Settings>;
    lifetime: ServerAccountScopeLifetime;
    shouldContinue?: () => boolean;
}>): Promise<void> {
    const current = () => params.lifetime.isCurrent() && params.shouldContinue?.() !== false;
    const settings = resolveScmDiffSummarySettings({ storedSettings: params.settings, catalogProfiles: [] });
    if (!settings.enabled || !settings.prefetch || !current()
        || !areServerProfileIdentifiersEquivalent(params.session.serverId, params.lifetime.scope.serverId)) return;
    const turns = deriveTurnChangeSetsFromMessages(
        params.messages.filter((message) => !isRecoveredHistoryTranscriptObservation(message)),
        null,
        params.session.sessionTurns,
    )
        .filter((turn) => turn.sessionId === params.session.id && turn.turnId === params.session.latestTurnId
            && readCompletedScmDiffSummaryCheckpointReceipt(turn));
    if (turns.length === 0) return;
    const metadata = readSessionOwnerMetadataView(params.session);
    const cwd = metadata?.path?.trim();
    if (!cwd) return;
    const controller = new AbortController();
    const retirement = params.lifetime.onRetire(() => {
        controller.abort();
        retireScmDiffSummaryScope(params.lifetime.scope);
    });
    try {
        await Promise.all(turns.map((turn) => {
            const receipt = readCompletedScmDiffSummaryCheckpointReceipt(turn);
            if (!receipt || !current()) return;
            return prefetchScmDiffSummary({ sessionId: params.session.id, scope: params.lifetime.scope,
                serverId: params.lifetime.scope.serverId, signal: controller.signal, shouldContinue: current,
                turnChangeSet: turn, settings: params.settings,
                input: { cwd, source: { kind: 'turnCheckpoint', sessionId: params.session.id, turnId: turn.turnId,
                    checkpointReceiptId: receipt.id, evidenceMode: 'checkpoint' },
                    outputs: ['walkthrough'],
                },
            });
        }));
    } finally { retirement.dispose(); }
}
