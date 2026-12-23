import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { approvalArtifactBodyMatchesHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import type { StoredApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';

import { ApprovalInlineDecisionBar, ApprovalInlineFields, useInlineApprovalDecision } from '@/components/approvals/ApprovalInlineDecision';
import { showApprovalReview } from '@/components/approvals/ApprovalReviewInPlace';
import { useApprovalArtifact } from '@/components/approvals/useApprovalArtifact';
import { Text } from '@/components/ui/text/Text';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { readRegisteredBrowserRuntimeControlAdapter } from '@/sync/domains/browser/actions/runtimeControlRegistry';
import { formatBrowserDisplayUrl } from '@/sync/domains/browser/shell';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import type { VoiceBrowserStep } from '@/voice/visual/voiceBrowserWork';

type StepApproval = NonNullable<VoiceBrowserStep['approval']>;

/** A Browser step that waits for the person: the page it is for and the ordinary approval of that Action. */
export function VoiceBrowserStepApproval({ approval }: Readonly<{ approval: StepApproval }>) {
    const scope = approval.selection.accountScope;
    const { artifact } = useApprovalArtifact({ artifactId: approval.artifactId, serverId: scope.serverId, scope, observeWhileUnfocused: true });
    const parsed = React.useMemo(() => typeof artifact?.body === 'string'
        ? approvalArtifactBodyMatchesHeaderV1(artifact.header ?? {}, artifact.body) : null, [artifact]);
    const request = parsed?.family === 'built_in' && parsed.request.v === 2 && parsed.request.status === 'open' ? parsed.request : null;
    return artifact && request ? <Decision approval={approval} artifact={artifact} request={request} /> : null;
}

function Decision({ approval, artifact, request }: Readonly<{
    approval: StepApproval; artifact: DecryptedArtifact; request: StoredApprovalRequestV2;
}>) {
    const { accountScope, target } = approval.selection;
    const decision = useInlineApprovalDecision({ id: artifact.id, header: artifact.header ?? null }, request,
        request.executionOriginV1.sessionId ?? request.createdBy.sessionId ?? '', accountScope.serverId);
    const phone = useDeviceType() === 'phone';
    // The tab may have moved on since it was shared; the page named here is the one the step would act on.
    const url = readRegisteredBrowserRuntimeControlAdapter(target.browserSessionId, target.viewId, accountScope)
        ?.readState()?.viewsById[target.viewId]?.currentUrl;
    return <View testID="voice-browser-work-approval" style={styles.approval}>
        {url ? <Text variant="meta" style={styles.page} selectable>{formatBrowserDisplayUrl(url)}</Text> : null}
        <ApprovalInlineFields decision={decision} serverId={accountScope.serverId} collapsed />
        <ApprovalInlineDecisionBar
            decision={decision}
            testIDPrefix="voice-browser-work-approval"
            layout={phone ? 'stacked' : 'inline'}
            onOpenPage={() => { showApprovalReview({ artifactId: artifact.id, serverId: accountScope.serverId, onDismissed: () => {} }); }}
            openPageLabel={t('approvals.review')}
        />
    </View>;
}

const styles = StyleSheet.create(theme => ({
    approval: { gap: theme.space.s8 },
    page: { color: theme.colors.text.secondary },
}));
