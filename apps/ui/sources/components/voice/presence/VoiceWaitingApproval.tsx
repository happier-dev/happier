import * as React from 'react';
import { View } from 'react-native';
import { z } from 'zod/mini';
import { StyleSheet } from 'react-native-unistyles';
import { approvalArtifactBodyMatchesHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import type { StoredApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';

import { readApprovalPreviewSummary } from '@/components/approvals/actionApprovalPresentation';
import { ApprovalInlineDecisionBar, ApprovalInlineFields, useInlineApprovalDecision } from '@/components/approvals/ApprovalInlineDecision';
import { ApprovalDecisionBar } from '@/components/approvals/ApprovalDecisionBar';
import { showApprovalReview } from '@/components/approvals/ApprovalReviewInPlace';
import { readApprovalArtifactTitleInput, useApprovalRequestTitle } from '@/components/approvals/approvalRequestTitle';
import { useMachineAccessApprovalNames } from '@/components/approvals/useMachineAccessApprovalNames';
import { useApprovalArtifact } from '@/components/approvals/useApprovalArtifact';
import { ApprovalDecisionFooter } from '@/components/tools/shell/approvals/ApprovalDecisionFooter';
import { ApprovalPromptChrome } from '@/components/tools/shell/approvals/ApprovalPromptChrome';
import { Text } from '@/components/ui/text/Text';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { formatBrowserDisplayUrl } from '@/sync/domains/browser/shell';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useStorage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { useSharedBrowserView } from '@/voice/visual/sharedBrowserView';
import type { VoiceBrowserStep } from '@/voice/visual/voiceBrowserWork';
import type { VoiceWaitingRequest } from '@/voice/visual/voiceWaitingRequest';

import { useVoiceWaitingApprovalCards } from './useVoiceWaitingRequests';

type OpenRequest = Readonly<{
    artifact: DecryptedArtifact;
    parsed: NonNullable<ReturnType<typeof approvalArtifactBodyMatchesHeaderV1>>;
    request: StoredApprovalRequestV2;
}>;

/** The request itself while it is open; the ordinary approval owns everything it says and does. */
function useOpenRequest(artifactId: string, scope: ServerAccountScope): OpenRequest | null {
    const { artifact } = useApprovalArtifact({ artifactId, serverId: scope.serverId, scope, observeWhileUnfocused: true });
    return React.useMemo(() => {
        const parsed = typeof artifact?.body === 'string' ? approvalArtifactBodyMatchesHeaderV1(artifact.header ?? {}, artifact.body) : null;
        return artifact && parsed?.family === 'built_in' && parsed.request.v === 2 && parsed.request.status === 'open'
            ? { artifact, parsed, request: parsed.request } : null;
    }, [artifact]);
}

function useDecision({ artifact, request }: OpenRequest, serverId: string, testID: string, approveLabel?: string) {
    const decision = useInlineApprovalDecision({ id: artifact.id, header: artifact.header ?? null }, request,
        request.executionOriginV1.sessionId ?? request.createdBy.sessionId ?? '', serverId);
    const phone = useDeviceType() === 'phone';
    return { decision, bar: <ApprovalInlineDecisionBar
        decision={decision}
        testIDPrefix={testID}
        layout={phone ? 'stacked' : 'inline'}
        onOpenPage={() => { showApprovalReview({ artifactId: artifact.id, serverId, onDismissed: () => {} }); }}
        openPageLabel={t('approvals.review')}
        approveLabel={approveLabel}
    /> };
}

const SentMessage = z.object({ message: z.string() });

/** The requests of this call, beside Mute and End, so the person can go on talking while one waits. */
export const VoiceWaitingApprovals = React.memo(function VoiceWaitingApprovals() {
    const scope = useStorage(state => state.profileScope);
    const { waiting, failedSend } = useVoiceWaitingApprovalCards(scope ?? null);
    return <>{waiting.map(request => request.local
        ? <ApprovalPromptChrome key={request.artifactId} testID="voice-share-use-approval" tone="attention"
            title={request.local.title} subtitle={request.local.body} subtitleNumberOfLines={5}
            footer={<ApprovalDecisionBar size="small"
                approve={{ label: t('computerUse.picker.accessValue'), testID: 'voice-share-use-approve', onPress: () => request.local?.decide('approve') }}
                reject={{ testID: 'voice-share-use-decline', onPress: () => request.local?.decide('reject') }} />}>
            {request.guidance === 'spoken_decision' ? <Text variant="meta">{t('voicePresence.needsYouHint.spoken')}</Text> : null}
        </ApprovalPromptChrome>
        : <WaitingApproval key={request.artifactId} {...request} />)}
        {failedSend ? <ApprovalPromptChrome testID="voice-waiting-approval" tone="danger" icon="warning-circle"
            title={t('session.askRecord.notSent')}
            headerAccessory={<ApprovalDecisionFooter testIDPrefix="voice-waiting-approval" isDeciding={false} onDismiss={failedSend.dismiss} />}>
            <View accessibilityRole="alert"><Text>{failedSend.explanation}</Text></View>
        </ApprovalPromptChrome> : null}
    </>;
});

function WaitingApproval({ artifactId, actionId, scope, guidance, sending }: VoiceWaitingRequest) {
    const open = useOpenRequest(artifactId, scope);
    // The call's own status word says that Voice works on it; only a message is something that is sent.
    if (sending) return actionId === 'session.message.send' ? <Text variant="meta">{t('voicePresence.browserWork.sending')}</Text> : null;
    return open ? <WaitingCard open={open} serverId={scope.serverId} spoken={guidance === 'spoken_decision'} /> : null;
}

function WaitingCard({ open, serverId, spoken }: Readonly<{ open: OpenRequest; serverId: string; spoken: boolean }>) {
    const { artifact, parsed, request } = open;
    const testID = 'voice-waiting-approval';
    const message = request.actionId === 'session.message.send' ? SentMessage.safeParse(request.actionArgs).data : undefined;
    const { decision, bar } = useDecision(open, serverId, testID, message ? t('common.send') : undefined);
    const { title } = useApprovalRequestTitle(readApprovalArtifactTitleInput(artifact, parsed), serverId);
    const machineAccessNames = useMachineAccessApprovalNames(request, serverId);
    const what = readApprovalPreviewSummary(request.preview, { ...request, machineAccessNames });
    // The title says where it goes; what goes along and the person's own words follow, and the rest waits behind Details.
    return <ApprovalPromptChrome testID={testID} tone="attention" title={title}
        subtitle={what === title ? null : what} subtitleNumberOfLines={3} footer={bar}>
        {message ? <Text style={styles.words} selectable>{message.message}</Text> : null}
        {spoken ? <Text variant="meta" style={styles.page}>{t('voicePresence.needsYouHint.spoken')}</Text> : null}
        <ApprovalInlineFields decision={decision} serverId={serverId} collapsed summary={message?.message} />
    </ApprovalPromptChrome>;
}

/** A Browser step that waits for the person: the page it is for and the ordinary approval of that Action. */
export function VoiceBrowserStepApproval({ approval }: Readonly<{ approval: NonNullable<VoiceBrowserStep['approval']> }>) {
    const open = useOpenRequest(approval.artifactId, approval.selection.accountScope);
    return open ? <BrowserStep approval={approval} open={open} /> : null;
}

function BrowserStep({ approval, open }: Readonly<{ approval: NonNullable<VoiceBrowserStep['approval']>; open: OpenRequest }>) {
    const { accountScope } = approval.selection;
    const testID = 'voice-browser-work-approval';
    const { decision, bar } = useDecision(open, accountScope.serverId, testID);
    // The page named here is the one the step would act on.
    const url = useSharedBrowserView(approval.selection)?.currentUrl;
    return <View testID={testID} style={styles.step}>
        {url ? <Text variant="meta" style={styles.page} selectable>{formatBrowserDisplayUrl(url)}</Text> : null}
        <ApprovalInlineFields decision={decision} serverId={accountScope.serverId} collapsed />
        {bar}
    </View>;
}

const styles = StyleSheet.create(theme => ({
    step: { gap: theme.space.s8 },
    words: { color: theme.colors.text.primary },
    page: { color: theme.colors.text.secondary },
}));
