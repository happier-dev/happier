import * as React from 'react';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { presentTranscriptLoadIssue } from '@/components/sessions/shell/transcriptLoadIssuePresentation';
import { buildExternalSessionsAgentBrowseHref } from '@/components/sessions/external/browse/externalSessionBrowseNavigation';
import { useHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { useAgentCatalogIdentities } from '@/agents/registry/useSessionAgentCatalogIdentity';
import { isEmbedWindowContext } from "@/embed/isEmbedWindowContext";
import { WarningActionBanner } from './WarningActionBanner';
import { ComposerAuxiliaryFrame } from './ComposerAuxiliaryFrame';
import { useNewSessionEntryRouter } from '@/components/sessions/new/navigation/newSessionEntry';
import { useServerScopedMachineLabel, useStorage } from '@/sync/domains/state/storage';
import { t, usePreferredLanguage } from '@/text';
import type { StorageSubscriptionScope } from "@/sync/domains/state/storageSubscriptions";
import type { StorageState } from "@/sync/store/types";
import { useVisibleSessionTranscriptRefresh } from './useVisibleSessionTranscriptRefresh';

type TranscriptLoadIssueBannerProps = Readonly<{
    sessionId: string; serverId: string | null; machineId: string | null; agentId: string | null;
    cloudCopyLeftAt?: number; retainedTranscriptVisible?: boolean; fallback?: React.ReactElement | null;
}>;

export function ExternalTranscriptLoadIssueBanner(props: TranscriptLoadIssueBannerProps | Readonly<{ retrySessionDetails: () => void }>) {
    if ('retrySessionDetails' in props) {
        return <ComposerAuxiliaryFrame>
            <WarningActionBanner testID="plan-change-metadata-load-issue" title={t('session.access.detailsUnreadableTitle')}
                actionLabel={t('common.retry')} actionTestID="plan-change-metadata-retry" onActionPress={props.retrySessionDetails} />
        </ComposerAuxiliaryFrame>;
    }
    return <TranscriptLoadIssueBanner {...props} />;
}

/**
 * Reports one typed transcript-load issue.
 *
 * The same issue means two different things to a reader depending on what is
 * behind the banner. Over a timeline that still shows its last known content,
 * the transcript is readable and only its refresh failed; with no timeline at
 * all, there is nothing safe to read. Saying "unavailable" in both places hides
 * from the reader that the rows in front of them are retained and may be stale.
 */
const TranscriptLoadIssueBanner = React.memo(function TranscriptLoadIssueBanner({
    sessionId,
    serverId,
    machineId,
    agentId,
    cloudCopyLeftAt,
    retainedTranscriptVisible = false,
    fallback = null,
}: TranscriptLoadIssueBannerProps) {
    const issueScope = React.useMemo<StorageSubscriptionScope>(
        () => ({
            sessionTranscriptLoadIssues: [sessionId],
            sessionCloudTranscriptObservations: [sessionId],
        }),
        [sessionId],
    );
    const selectIssue = React.useCallback(
        (state: StorageState) => state.sessionTranscriptLoadIssues[sessionId] ?? state.getSessionCloudTranscriptIssue(sessionId),
        [sessionId],
    );
    const issue = useStorage(selectIssue, issueScope);
    // The same catalog identity the header mark reads names the Agent in a format failure.
    const agentEntry = useAgentCatalogIdentities({ agentIds: agentId ? [agentId] : [], machineId, serverId })[0]?.entry;
    const agentName = agentEntry?.title ?? null;
    const [retrying, setRetrying] = React.useState(false);
    const retryInFlightRef = React.useRef(false);
    // The same where-and-why context the Files pane gives: the Machine or Home the read could not reach.
    const machineName = useServerScopedMachineLabel(serverId, machineId);
    const homeProfile = serverId ? getServerProfileById(serverId) : null;
    // Only a saved Home has a name to give; an unknown profile would read as the product name.
    const homeLabel = useHomeDisplayLabel(homeProfile);
    const homeName = homeProfile ? homeLabel || null : null;
    usePreferredLanguage();
    const router = useNewSessionEntryRouter();
    const needsNativeLocation = issue?.kind === 'authority_unavailable'
        && (issue.reason === 'native_source_not_recorded' || issue.reason === 'native_transcript_missing');
    const browseAgent = needsNativeLocation ? agentEntry?.identity : null;
    const browse = browseAgent && agentId && machineId && machineName && !isEmbedWindowContext()
        ? buildExternalSessionsAgentBrowseHref({ agent: browseAgent, agentId, machineId, serverId })
        : null;
    const cloudCopyLeftDate = needsNativeLocation && cloudCopyLeftAt !== undefined
        ? formatWithCachedDateTimeFormatter(cloudCopyLeftAt, undefined, { year: 'numeric', month: 'long', day: 'numeric' })
        : null;
    // What is already on screen stays, and needs no explanation while its Session sleeps.
    const presented = issue && !(retainedTranscriptVisible && issue.kind === 'authority_unavailable' && issue.reason === 'session_asleep') ? presentTranscriptLoadIssue(issue, {
        retainedTranscriptVisible, machineName, homeName, agentName, cloudCopyLeftDate,
    }) : null;
    const retryable = presented?.retryable ?? false;
    const refresh = useVisibleSessionTranscriptRefresh(sessionId, serverId);
    const handleRetry = React.useCallback(async () => {
        if (!retryable || retryInFlightRef.current) return;
        retryInFlightRef.current = true;
        setRetrying(true);
        try {
            await refresh();
        } catch {
            // Sync records the typed failure at the transcript-loading owner. Keep the
            // banner mounted with that current outcome instead of creating a second error path.
        } finally {
            retryInFlightRef.current = false;
            setRetrying(false);
        }
    }, [refresh, retryable]);

    if (!issue || !presented) return fallback;
    const actionLabel = browse ? t('externalSessions.browseOpenExisting')
        : retryable ? t('status' in issue ? 'common.refresh' : 'common.retry') : undefined;

    const banner = (
                <WarningActionBanner
                    testID="session.externalTranscript.loadIssue"
                    title={presented?.title}
                    body={presented?.body}
                    actionLabel={actionLabel}
                    actionAccessibilityLabel={actionLabel}
                    actionTestID={browse ? 'session.externalTranscript.loadIssue.browse'
                        : retryable ? 'session.externalTranscript.loadIssue.retry' : undefined}
                    onActionPress={browse ? () => router.push(browse) : retryable ? handleRetry : undefined}
                    actionBusy={retrying}
                    disabled={retrying}
                />
    );
    return <ComposerAuxiliaryFrame>{banner}</ComposerAuxiliaryFrame>;
});
