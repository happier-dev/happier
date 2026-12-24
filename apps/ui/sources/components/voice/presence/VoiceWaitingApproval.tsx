import * as React from 'react';
import { View } from 'react-native';
import { z } from 'zod/mini';
import { StyleSheet } from 'react-native-unistyles';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { approvalArtifactBodyMatchesHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import type { StoredApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';

import { readApprovalPreviewSummary } from '@/components/approvals/actionApprovalPresentation';
import { ApprovalInlineDecisionBar, ApprovalInlineFields, useInlineApprovalDecision } from '@/components/approvals/ApprovalInlineDecision';
import { showApprovalReview } from '@/components/approvals/ApprovalReviewInPlace';
import { readApprovalArtifactTitleInput, useApprovalRequestTitle } from '@/components/approvals/approvalRequestTitle';
import { useApprovalReferenceReading } from '@/components/approvals/approvalReferenceReading';
import { useApprovalArtifact } from '@/components/approvals/useApprovalArtifact';
import { ApprovalPromptChrome } from '@/components/tools/shell/approvals/ApprovalPromptChrome';
import { Text } from '@/components/ui/text/Text';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { readRegisteredBrowserRuntimeControlAdapter } from '@/sync/domains/browser/actions/runtimeControlRegistry';
import { formatBrowserDisplayUrl } from '@/sync/domains/browser/shell';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useStorage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import type { VoiceBrowserStep } from '@/voice/visual/voiceBrowserWork';
import type { VoiceWaitingRequest } from '@/voice/visual/voiceWaitingRequest';

import { useVoiceVisualFeature } from './useVoiceVisualFeature';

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

const SentMessage = z.object({ sessionId: z.string(), serverId: z.optional(z.string()), message: z.string() });

const noSubscription = () => () => {};
const NOTHING: readonly VoiceWaitingRequest[] = [];
const readNothing = () => NOTHING;

/** What Voice asked for and only the person's own tap can start. */
export function useVoiceWaitingRequests(scope: ServerAccountScope | null): readonly VoiceWaitingRequest[] {
    const requests = useVoiceVisualFeature(scope)?.waitingRequests;
    const read = requests?.read ?? readNothing;
    return React.useSyncExternalStore(requests?.subscribe ?? noSubscription, read, read);
}

/** The requests of this call, beside Mute and End, so the person can go on talking while one waits. */
export const VoiceWaitingApprovals = React.memo(function VoiceWaitingApprovals() {
    const scope = useStorage(state => state.profileScope);
    return <>{useVoiceWaitingRequests(scope ?? null).map(request => <WaitingApproval key={request.artifactId} {...request} />)}</>;
});

function WaitingApproval({ artifactId, scope }: VoiceWaitingRequest) {
    const open = useOpenRequest(artifactId, scope);
    return open ? <WaitingCard open={open} serverId={scope.serverId} /> : null;
}

function WaitingCard({ open, serverId }: Readonly<{ open: OpenRequest; serverId: string }>) {
    const { artifact, parsed, request } = open;
    const testID = 'voice-waiting-approval';
    const message = request.actionId === 'session.message.send' ? SentMessage.safeParse(request.actionArgs).data : undefined;
    const { decision, bar } = useDecision(open, serverId, testID, message ? t('common.send') : undefined);
    const { title } = useApprovalRequestTitle(readApprovalArtifactTitleInput(artifact, parsed), serverId);
    const session = useApprovalReferenceReading(message ? { kind: 'session', id: message.sessionId, serverId: message.serverId } : undefined,
        message?.sessionId ?? '', serverId, { exactRead: true });
    const what = readApprovalPreviewSummary(request.preview, request);
    // Where it goes and what goes along lead; the person's own words follow, and the rest waits behind Details.
    return <ApprovalPromptChrome testID={testID} tone="attention" title={title}
        subtitle={joinHappierFacts(message ? session.text : null, what === title ? null : what)} subtitleNumberOfLines={3} footer={bar}>
        {message ? <Text style={styles.words} selectable>{message.message}</Text> : null}
        <ApprovalInlineFields decision={decision} serverId={serverId} collapsed summary={message?.message} />
    </ApprovalPromptChrome>;
}

/** A Browser step that waits for the person: the page it is for and the ordinary approval of that Action. */
export function VoiceBrowserStepApproval({ approval }: Readonly<{ approval: NonNullable<VoiceBrowserStep['approval']> }>) {
    const open = useOpenRequest(approval.artifactId, approval.selection.accountScope);
    return open ? <BrowserStep approval={approval} open={open} /> : null;
}

function BrowserStep({ approval, open }: Readonly<{ approval: NonNullable<VoiceBrowserStep['approval']>; open: OpenRequest }>) {
    const { accountScope, target } = approval.selection;
    const testID = 'voice-browser-work-approval';
    const { decision, bar } = useDecision(open, accountScope.serverId, testID);
    // The tab may have moved on since it was shared; the page named here is the one the step would act on.
    const url = readRegisteredBrowserRuntimeControlAdapter(target.browserSessionId, target.viewId, accountScope)
        ?.readState()?.viewsById[target.viewId]?.currentUrl;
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
