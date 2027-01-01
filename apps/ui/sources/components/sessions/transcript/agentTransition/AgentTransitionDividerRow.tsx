import { formatAgentLikeIdForDisplay } from '@/agents/catalog/formatAgentLikeIdForDisplay';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { useTranscriptMachineId } from '@/components/sessions/transcript/source/appSessionTranscriptSource';
import { buildScopedSessionRouteHref, formatSessionCutoffJumpSeq } from '@/hooks/session/sessionRouteServerScope';

import { resolveAgentExecutionTargetFromSessionMetadata, resolveAgentIdFromSessionMetadata } from '@happier-dev/agents';
import { isCustomAcpAgentContributionIdentityV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { formatLegacyConfiguredAcpAgentId, readLegacyConfiguredAcpBackendId } from '@happier-dev/protocol/backends/targets/compat/customAcp';
import {
    SESSION_ROUTE_MODEL_TRANSITION_DIVIDER_MESSAGE,
    type SessionAgentTransitionDividerV1,
    type SessionTransitionDivider,
} from '@happier-dev/protocol/sessions/agentTransitionDivider';
import { MultiProviderPoolPinV1Schema, type MultiProviderPoolSwitchV1 } from '@happier-dev/protocol/connect/multiProviderPoolV1';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { getAgentCore } from '@/agents/catalog/catalog';
import { resolveConfiguredAcpAgentCatalogProjection } from '@/agents/backendCatalog/agentCatalogProjection';
import { Icon } from '@/components/ui/icons/Icon';
import { TRANSCRIPT_SEPARATOR_TITLE_TEXT_STYLE, TranscriptSeparatorRow } from '@/components/sessions/transcript/separators/TranscriptSeparatorRow';
import { connectedServicePoolOutcomeText, connectedServicePoolServiceLabel } from '@/components/sessions/connectedServices/diagnostics/poolExclusionPresentation';
import { buildMultiProviderPoolSettingsRoute } from '@/components/settings/connectedServices/collection/connectedServicesCollectionRoutes';
import { formatMultiProviderPoolModelLabel } from '@/components/settings/connectedServices/multiProviderPoolEditorModel';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { runSessionAgentTransitionOnMachine } from '@/sync/ops/sessionAgentTransition';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { readSessionOwnerMetadataView, SESSION_OWNER_METADATA_PROJECTION } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { useActiveServerAccountScope, useSessionSelector } from '@/sync/store/hooks';
import { useAcpCatalogDataForServer } from '@/sync/store/useAcpCatalog';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { t } from '@/text';

import {
    AgentTransitionDividerTitle,
    buildAgentTransitionTitleParts,
    type AgentTransitionTitleAgent,
} from './AgentTransitionDividerTitle';
import { openAgentTransitionHandedOverContextModal } from './openAgentTransitionHandedOverContextModal';

function resolveAgentSlot(agentId: string, configuredId: string | null,
    catalog: ReturnType<typeof useAcpCatalogDataForServer>): AgentTransitionTitleAgent {
    const definition = configuredId ? catalog?.definitions.find(candidate => candidate.id === configuredId) : undefined;
    const core = getAgentCore(agentId);
    return {
        label: definition ? resolveConfiguredAcpAgentCatalogProjection(definition, { enabledAgentIds: [] }).title
            : core ? formatAgentLikeIdForDisplay(core.id) : t('newSession.wizardSection.agent'),
        markAgentId: agentId,
    };
}

/**
 * The boundary where this Session changed Agent.
 *
 * The divider is stored as an ordinary `type:'message'` agent event so that a
 * reader which predates the feature still shows something truthful. A reader
 * that understands the sidecar owes the user more than that prose: this is a
 * structural boundary in the conversation, and the transcript already has one
 * treatment for structural boundaries. It reuses that treatment — the same rule
 * the fork-lineage divider follows — rather than adding a second one.
 *
 * It is also the only place a reader can ask what actually crossed the boundary,
 * so the chip opens a card that rebuilds it. The chip itself stays a chip: the
 * affordance is one caret, not a second control or a banner, because the row is
 * chrome between messages and must not compete with them.
 */
type TransitionDividerRowProps = Readonly<{
    divider: SessionTransitionDivider;
    poolSwitch?: MultiProviderPoolSwitchV1 | null;
    sessionId?: string | null;
}>;

const dividerChrome = {
    testID: 'transcript-agent-transition-divider',
    chipTestID: 'transcript-agent-transition-divider-chip',
    iconName: 'arrows-left-right',
} as const;

export function AgentTransitionDividerRow(props: TransitionDividerRowProps): React.ReactElement {
    if (props.divider.v === 1) {
        if (props.divider.reason === 'native_state_missing') {
            const title = t('session.agentContinuation.nativeStateMissing');
            return (
                <TranscriptSeparatorRow
                    {...dividerChrome}
                    title={title}
                    titleTestID="transcript-agent-transition-divider-title"
                    wrapTitle
                />
            );
        }
        return <AgentHandoffDividerRow {...props} divider={props.divider} />;
    }
    const { from, to } = props.divider;
    const title = from.modelId === to.modelId
        ? SESSION_ROUTE_MODEL_TRANSITION_DIVIDER_MESSAGE
        : t('session.agentContinuation.dividerTitle', { from: from.modelId, to: to.modelId });
    return <TranscriptSeparatorRow {...dividerChrome} title={title} accessibilityLabel={title} />;
}

function AgentHandoffDividerRow(props: Readonly<{
    divider: SessionAgentTransitionDividerV1;
    poolSwitch?: MultiProviderPoolSwitchV1 | null;
    /** Absent on hosts that render an event without Session context. */
    sessionId?: string | null;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const transcriptSource = useSessionTranscriptSource();
    const serverId = transcriptSource.serverId;
    const fromConfiguredId = readLegacyConfiguredAcpBackendId(props.divider.fromAgentId);
    const toConfiguredId = readLegacyConfiguredAcpBackendId(props.divider.toAgentId);
    // Historical dividers can use the viewer's retained labels without starting catalog reads.
    const catalog = useAcpCatalogDataForServer(serverId, fromConfiguredId || toConfiguredId ? undefined : null, { enabled: false });
    const from = resolveAgentSlot(props.divider.fromAgentId, fromConfiguredId, catalog);
    const to = resolveAgentSlot(props.divider.toAgentId, toConfiguredId, catalog);
    // The plain sentence stays the row's accessible name and the card's
    // subtitle: a screen reader is handed no marks, and neither is the modal
    // chrome, so both need the boundary said in words.
    const title = t('session.agentContinuation.dividerTitle', { from: from.label, to: to.label });
    const titleParts = buildAgentTransitionTitleParts({ from, to });

    const sessionId = typeof props.sessionId === 'string' ? props.sessionId.trim() : '';
    // A PRIMITIVE, not the Session record. This row sits in the transcript, which is
    // rewritten on every chunk of a live turn, and the only thing it needs off the
    // Session is the machine the card will address. A whole-record subscription
    // re-rendered it once per unrelated write (MEASURED; see the sibling
    // `.subscriptionWidth` test); a string compares by value, so it now re-renders
    // exactly when the answer moves.
    const machineId = useTranscriptMachineId();

    // `0` is a recorded cutoff meaning "nothing was carried over" — a fact the
    // card says its own sentence for. It is never absent: the sidecar schema
    // requires a non-negative integer here, so a divider that omits it fails the
    // strict parse and never reaches this row as a divider at all.
    const cutoff = props.divider.sourceCutoffSeqInclusive;

    const handleOpen = React.useCallback(() => {
        if (!sessionId || transcriptSource.navigate === null) return;
        openAgentTransitionHandedOverContextModal({
            sessionId,
            machineId,
            serverId,
            sourceCutoffSeqInclusive: cutoff,
            // Present only on a native return, and the reason the card can show
            // that boundary's away-delta at all: the bound it came from is
            // device-local and the next departure overwrites it, so the divider
            // is the only surviving copy.
            returningAgentLastSeenSeqInclusive: props.divider.returningAgentLastSeenSeqInclusive ?? null,
            sourceAgentId: props.divider.fromAgentId,
            targetAgentId: props.divider.toAgentId,
            boundaryTitle: title,
            // Same-Session boundary, so the jump target is this transcript. The
            // fork divider pushes its PARENT Session's route because its source
            // is a different Session; here a push would stack a duplicate of the
            // screen the reader is already on. The app source navigation adapter
            // preserves that same `jumpSeq` contract by updating the route parameter.
            onJumpToCutoff: cutoff > 0
                ? () => transcriptSource.navigate?.(buildScopedSessionRouteHref({ sessionId, serverId, query: { jumpSeq: formatSessionCutoffJumpSeq(cutoff) } }))
                : null,
        });
    }, [
        cutoff,
        machineId,
        props.divider.fromAgentId,
        props.divider.returningAgentLastSeenSeqInclusive,
        props.divider.toAgentId,
        transcriptSource,
        serverId,
        sessionId,
        title,
    ]);

    if (props.poolSwitch) {
        return <PoolSwitchNotice
            update={props.poolSwitch}
            targetAgentId={props.divider.toAgentId}
            sessionId={sessionId}
            machineId={machineId}
            onOpenContext={sessionId && transcriptSource.navigate ? handleOpen : undefined}
        />;
    }

    return (
        <TranscriptSeparatorRow
            {...dividerChrome}
            title={title}
            titleContent={(
                <AgentTransitionDividerTitle
                    testID="transcript-agent-transition-divider-title"
                    parts={titleParts}
                    machineId={machineId}
                    serverId={serverId}
                />
            )}
            // Stated even on the inert arm: the label is a run of words and
            // marks, so the sentence has to be carried by the accessible name
            // rather than reassembled from whatever fragments a reader exposes.
            accessibilityLabel={title}
            {...(sessionId && transcriptSource.navigate !== null
                ? {
                    onPress: handleOpen,
                    accessibilityLabel: `${title}. ${t('session.agentContinuation.handedOver.open')}`,
                    rightAccessory: (
                        <View style={styles.affordance}>
                            <Icon name="caret-right" size={12} color={theme.colors.text.tertiary} />
                        </View>
                    ),
                }
                : {})}
        />
    );
}

/** A committed pool change shares the transition divider and its context affordance. */
function PoolSwitchNotice(props: Readonly<{
    update: MultiProviderPoolSwitchV1;
    targetAgentId: SessionAgentTransitionDividerV1['toAgentId'];
    sessionId: string;
    machineId: string | null;
    onOpenContext?: () => void;
}>) {
    const { theme } = useUnistyles();
    const source = useSessionTranscriptSource();
    const activeScope = useActiveServerAccountScope();
    const { viewerScope } = source.useAuthorship();
    const [switching, setSwitching] = React.useState(false);
    const update = props.update;
    const currentAgentId = useSessionSelector(
        source.kind === 'app' && source.actions && props.sessionId === source.sessionId ? source.sessionId : '',
        source.serverId,
        session => {
            if (!session) return null;
            const metadata = readSessionOwnerMetadataView(session);
            if (!metadata) return null;
            const pin = session[SESSION_OWNER_METADATA_PROJECTION]?.ownerMetadata.connectedServices?.multiProviderPoolPinV1
                ?? MultiProviderPoolPinV1Schema.safeParse(metadata.multiProviderPoolPinV1).data;
            if (!pin || pin.pool.id !== update.poolId || pin.activeLegIndex === update.sourceLegIndex) return null;
            const agentId = resolveAgentIdFromSessionMetadata(metadata);
            const target = resolveAgentExecutionTargetFromSessionMetadata(metadata, agentId);
            return target?.definitionId && isCustomAcpAgentContributionIdentityV1(target.identity)
                ? formatLegacyConfiguredAcpAgentId(target.definitionId) : agentId;
        },
    );
    const title = t('multiProviderPools.switched', {
        source: connectedServicePoolServiceLabel(update.sourceServiceId),
        target: connectedServicePoolServiceLabel(update.targetServiceId), pool: update.poolLabel,
    });
    const reasons = connectedServicePoolOutcomeText(update);
    // What happened leads in ink; why, and the model the session continues on, follow quietly beneath it.
    const detail = [reasons, formatMultiProviderPoolModelLabel(props.targetAgentId, update.modelId, update.effort?.valueId)].filter(Boolean).join(' · ');
    const facts = [title, detail].filter(Boolean).join(' · ');
    const canSwitch = Boolean(currentAgentId && props.machineId);
    const canManage = Boolean(source.navigate && viewerScope && areServerAccountScopesEqual(activeScope, viewerScope));
    const switchBack = async () => {
        if (!props.machineId || !currentAgentId || switching) return;
        setSwitching(true);
        try {
            const result = await runSessionAgentTransitionOnMachine({
                machineId: props.machineId, serverId: source.serverId,
                expectedAccountId: viewerScope?.accountId,
                request: {
                    v: 1, sessionId: props.sessionId, expectedCurrentAgentId: currentAgentId,
                    selection: { v: 1, agentId: currentAgentId, multiProviderPoolLegIndex: update.sourceLegIndex },
                },
            });
            if ('ok' in result || result.type !== 'accepted') {
                const message = 'ok' in result
                    ? resolveActionExecutionFailureMessage(result, result.error)
                    : 'errorDetail' in result && result.errorDetail ? result.errorDetail.message
                        : 'code' in result ? result.code : t('common.requestFailed');
                Modal.alert(t('multiProviderPools.switchBack'), message ?? t('common.requestFailed'));
            }
        } finally {
            setSwitching(false);
        }
    };
    return <View testID="transcript-multi-provider-pool-switch">
        <TranscriptSeparatorRow
            iconName="arrows-left-right"
            title={title}
            titleContent={<Text style={[TRANSCRIPT_SEPARATOR_TITLE_TEXT_STYLE, { color: theme.colors.text.primary }]}>{title}</Text>}
            subtitle={detail || null}
            onPress={props.onOpenContext}
            accessibilityLabel={props.onOpenContext ? `${facts}. ${t('session.agentContinuation.handedOver.open')}` : facts}
        />
        {canSwitch || canManage ? <View style={styles.poolActions}>
            {canSwitch ? <HappierPressable
                testID="transcript-multi-provider-pool-switch-back"
                accessibilityRole="button"
                disabled={switching}
                onPress={() => fireAndForget(switchBack(), { tag: 'multi-provider-pool-switch-back' })}
            ><Text style={styles.action}>{t('multiProviderPools.switchBack')}</Text></HappierPressable> : null}
            {canManage ? <HappierPressable
                testID="transcript-multi-provider-pool-manage"
                accessibilityRole="link"
                onPress={() => {
                    if (areServerAccountScopesEqual(getActiveServerAccountScope(), viewerScope)) {
                        source.navigate?.(buildMultiProviderPoolSettingsRoute(update.poolId));
                    }
                }}
            ><Text style={styles.action}>{t('multiProviderPools.manage')}</Text></HappierPressable> : null}
        </View> : null}
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    affordance: {
        // Optical, not geometric: the caret's ink sits left of its box centre,
        // so it is nudged right to look centred against the chip's end padding.
        paddingLeft: 1,
        alignItems: 'center',
        justifyContent: 'center',
    },
    // Two quiet links under the notice, centred on it; they wrap on a phone rather than crowd the sentence.
    poolActions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', columnGap: theme.space.s16, paddingHorizontal: theme.space.s16 },
    action: {
        ...TRANSCRIPT_SEPARATOR_TITLE_TEXT_STYLE,
        color: theme.colors.text.secondary,
        textDecorationLine: 'underline',
        textDecorationColor: theme.colors.border.strong,
        paddingVertical: theme.space.s6,
    },
}));
