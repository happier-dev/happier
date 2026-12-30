import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { ToolCall } from '@happier-dev/session-core/messages';
import { DESIGN_PLUGIN_ID, DESIGN_STUDIO_ID, DesignProposalCreateResultSchema, resolveDesignStudioArtifactPath } from '@happier-dev/plugins-design';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { projectPluginUiOpenSurfaceFailureCauseV1 } from '@happier-dev/protocol/plugins/ui';

import { usePluginSurfaceDestinationNavigationBinding } from '@/components/plugins/surfaces/pluginSurfaceDestinationNavigation';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { Text } from '@/components/ui/text/Text';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { useCanvasEditProposalOutcome, type CanvasEditProposalOutcome } from '@/sync/ops/discussions/useCanvasEditProposalOutcome';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { useOptionalSessionTranscriptSource } from '../source/SessionTranscriptSourceContext';
import { readTranscriptDesignProposalOutputs } from './transcriptToolResultCardModel';

/** The saved proposal a call produced. A refusal or a request still waiting for approval is not one. */
function readProposal(tool: ToolCall) {
    for (const output of readTranscriptDesignProposalOutputs(tool)) {
        const parsed = DesignProposalCreateResultSchema.safeParse(output);
        if (!parsed.success) continue;
        const message = 'firstMessage' in parsed.data ? parsed.data.firstMessage : parsed.data.message;
        const content = message.content;
        if (!content || !('kind' in content) || content.kind !== 'canvas_edit_proposal') continue;
        const { target } = content.proposal;
        return { ref: message.messageRef, name: parsed.data.designName, count: parsed.data.changeCount,
            artifactId: target.ref.artifactId, baseVersion: target.baseRevision.bodyVersion, round: parsed.data.round };
    }
    return null;
}

type Proposal = NonNullable<ReturnType<typeof readProposal>>;

export default React.memo(function DesignProposalActionResultReference(props: Readonly<{ tool: ToolCall; contentDemand: boolean }>) {
    const proposal = React.useMemo(() => readProposal(props.tool), [props.tool]);
    return proposal ? <DesignProposalRow proposal={proposal} contentDemand={props.contentDemand} /> : null;
});

function describeOutcome(outcome: CanvasEditProposalOutcome, { name, count }: Pick<Proposal, 'name' | 'count'>, viewerAccountId: string | null): { icon: IconName; text: string } {
    const own = outcome.decidedBy.accountId === viewerAccountId;
    if (outcome.state === 'accepted') {
        const facts = { count, n: outcome.acceptedRevision.bodyVersion, name };
        return { icon: 'check', text: own ? t('artifacts.browser.designProposal.acceptedByYou', facts) : t('artifacts.browser.designProposal.accepted', facts) };
    }
    return { icon: 'arrow-counter-clockwise', text: own
        ? t('artifacts.browser.designProposal.declinedByYou', { name }) : t('artifacts.browser.designProposal.declined', { name }) };
}

/** Reads what became of the proposal and where Review goes; the row itself only presents. */
function DesignProposalRow({ proposal, contentDemand }: Readonly<{ proposal: Proposal; contentDemand: boolean }>) {
    const source = useOptionalSessionTranscriptSource();
    const openSurface = usePluginSurfaceDestinationNavigationBinding()?.openSurface;
    const { outcome, viewerAccountId } = useCanvasEditProposalOutcome(proposal.ref, { enabled: source?.kind === 'app', demand: contentDemand });
    const [refusal, setRefusal] = React.useState<string | null>(null);
    const subPath = resolveDesignStudioArtifactPath(DESIGN_WORK_ARTIFACT_KIND_V1, proposal.artifactId);
    // Design pages open on the active Home only. A proposal from another Home stays readable here and is reviewed
    // from the design on its own Home.
    const activeHome = useActiveServerAccountScopeLifetime();
    const onActiveHome = activeHome !== null
        && areServerProfileIdentifiersEquivalent(proposal.ref.discussion.serverId, activeHome.scope.serverId);
    const review = source?.kind === 'app' && openSurface && subPath && onActiveHome ? () => {
        setRefusal(null);
        // The page owner opens the design on this proposal, or says why it can't. Naming the Home the press was made
        // on lets it refuse once that Home is no longer the active one.
        fireAndForget(Promise.resolve(openSurface({ destination: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_STUDIO_ID },
            subPath, input: { proposal: proposal.ref, ...(proposal.round ? { round: proposal.round } : {}) } }, activeHome.scope)).then((opened) => {
            if (!opened.ok) setRefusal(resolveActionExecutionFailureMessage({ ok: false, errorCode: opened.code,
                failureCause: projectPluginUiOpenSurfaceFailureCauseV1(opened.reason) },
            t('pluginSurfaces.openRefusal.plugin_surface_open_unavailable')));
        }), { tag: 'transcript.design-proposal.review' });
    } : undefined;
    return <DesignProposalRowView proposal={proposal} outcome={outcome} viewerAccountId={viewerAccountId} onReview={review} refusal={refusal} />;
}

/** One quiet Design row where the agent proposed the change: Review while it waits, what became of it afterwards. */
export function DesignProposalRowView({ proposal, outcome, viewerAccountId, onReview, refusal }: Readonly<{
    proposal: Pick<Proposal, 'name' | 'count' | 'baseVersion'>;
    outcome: CanvasEditProposalOutcome | null;
    viewerAccountId: string | null;
    onReview?: () => void;
    /** Why the design didn't open on the last Review. */
    refusal?: string | null;
}>) {
    const { theme } = useUnistyles();
    if (outcome) {
        const settled = describeOutcome(outcome, proposal, viewerAccountId);
        return <View testID="transcript-design-proposal-settled" style={styles.settled} accessibilityLiveRegion="polite">
            <Icon name={settled.icon} size={ICON_SIZE.xs} color={theme.colors.text.tertiary} />
            <Text variant="meta" style={styles.settledText}>{settled.text}</Text>
        </View>;
    }
    return <View style={styles.row}>
        <SurfaceCard padding="none" style={styles.card}>
            <Item
                testID="transcript-design-proposal"
                icon={<Icon name="pencil-simple" size={ICON_SIZE.md} color={theme.colors.text.secondary} />}
                title={t('artifacts.browser.designProposal.title', { name: proposal.name })}
                subtitle={t('artifacts.browser.designProposal.meta', { count: proposal.count, n: proposal.baseVersion })}
                detail={onReview ? t('approvals.review') : undefined}
                mode={onReview ? 'interactive' : 'info'}
                onPress={onReview}
            />
        </SurfaceCard>
        {refusal ? <Text testID="transcript-design-proposal-refusal" variant="meta" style={styles.refusal} accessibilityLiveRegion="polite">
            {refusal}
        </Text> : null}
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    row: { paddingTop: theme.space.s8 },
    card: { overflow: 'hidden' },
    settled: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, paddingTop: theme.space.s8 },
    settledText: { flex: 1, minWidth: 0, color: theme.colors.text.secondary },
    refusal: { paddingTop: theme.space.s8, color: theme.colors.text.secondary },
}));
