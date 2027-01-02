import * as React from 'react';
import { parseBackendTargetKeyV2, readBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { areSameAgentRoutingIdentityV1, buildQualifiedPluginContributionKey, normalizeBundledAgentRoutingIdV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { canKeepBackgroundRunFromWritingV1 } from '@happier-dev/protocol/plugins/contributions/agentSessionCapabilities';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { useObservedMachineAgents } from '@/agents/machineAgents/useMachineAgents';
import { MachineAgentMark } from '@/components/machines/agents/MachineAgentMark';
import type { AgentInputExtraActionChip } from '@/components/sessions/agentInput/agentInputContracts';
import { AGENT_INPUT_CHIP_ICON_SIZE_PX, AGENT_INPUT_CHIP_ICON_STYLE, AGENT_INPUT_MENU_ICON_SIZE_PX } from '@/components/sessions/agentInput/definitions/agentInputChipIconMetrics';
import { AgentInputRailChip } from '@/components/sessions/agentInput/definitions/agentInputChipRowReach';
import { Icon } from '@/components/ui/icons/Icon';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { normalizeNodeForView } from '@/components/ui/rendering/normalizeNodeForView';
import { SelectionList, type SelectionListStep } from '@/components/ui/selectionList';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { VersionDrawer } from './useVisitorChangeDraft';

const CHIP_KEY = 'visitor-change-versions';
const COUNTS = ['1', '2', '3', '4'] as const;
const COUNT_TABS = COUNTS.map((count) => ({ id: count, label: count }));

/** The Agent the composer starts, as it reports it. */
export type ComposerAgent = Readonly<{ agentId: string; label: string; machineId: string | null; targetKey?: string | null }>;

/** On the live page, built into the app, or as the Agent finds best for the page. */
export type VersionsReach = 'agent' | 'page' | 'release';

export type VersionsChoice = Readonly<{
    versions: number;
    onVersions: (versions: number) => void;
    /** Who draws besides the composer's own Agent; null when it draws all of them. */
    drawWith: VersionDrawer | null;
    onDrawWith: (drawer: VersionDrawer | null) => void;
    reach: VersionsReach;
    onReach: (reach: VersionsReach) => void;
}>;

type Choice = VersionsChoice & Readonly<{ serverId: string; agent: ComposerAgent | null }>;

/** How many versions, who draws them, and how they get to visitors. */
export const VersionsChoiceContent = React.memo(function VersionsChoiceContent({ versions, onVersions, drawWith, onDrawWith, reach, onReach, serverId, agent }: Choice) {
    const { theme } = useUnistyles();
    const { agents } = useObservedMachineAgents({ serverId, machineId: agent?.machineId });
    const projection = useDaemonMergedProjectionInputs({ serverId, machineId: agent?.machineId, sections: ['agentsById'] });
    const projectedAgents = projection.phase === 'ready' ? projection.inputs?.pluginProjectionV2?.agentsById : undefined;
    const step = React.useMemo((): SelectionListStep | null => {
        if (!agent) return null;
        const refusedAgents = new Set<string>();
        for (const [routingId, entry] of Object.entries(projectedAgents ?? {})) {
            if (entry.identity && !canKeepBackgroundRunFromWritingV1(entry.capabilities)) {
                refusedAgents.add(normalizeBundledAgentRoutingIdV1(routingId));
                refusedAgents.add(normalizeBundledAgentRoutingIdV1(buildQualifiedPluginContributionKey(entry.identity)));
            }
        }
        const refusesDrawing = (agentId: string) => refusedAgents.has(normalizeBundledAgentRoutingIdV1(agentId));
        const firstKey = readBackendTargetKeyV2(agent.targetKey);
        const firstTarget = firstKey === null ? null : parseBackendTargetKeyV2(firstKey);
        const soloDisabled = refusesDrawing(firstTarget?.kind === 'agent' ? buildQualifiedPluginContributionKey(firstTarget.identity) : agent.agentId);
        const disabledReason = t('errors.rolePolicyUnenforceable');
        const mark = (id: string, size: number) => <MachineAgentMark agentId={id} machineId={agent.machineId} serverId={serverId} size={size} />;
        const others = agents.filter((candidate) => candidate.state === 'ready' && !areSameAgentRoutingIdentityV1(candidate.agentId, agent.agentId))
            .map((candidate) => ({ agentId: candidate.agentId, name: candidate.title }));
        if (drawWith && !areSameAgentRoutingIdentityV1(drawWith.agentId, agent.agentId)
            && (soloDisabled || refusesDrawing(drawWith.agentId))
            && !others.some((other) => areSameAgentRoutingIdentityV1(other.agentId, drawWith.agentId))) {
            others.push(drawWith);
        }
        return { id: CHIP_KEY, sections: [{ kind: 'static', id: 'who', title: t('pageChanges.whoDraws'), options: [
            { id: agent.agentId, label: agent.label, subtitle: soloDisabled ? disabledReason : t('pageChanges.drawsAll'),
                disabled: soloDisabled, icon: () => normalizeNodeForView(mark(agent.agentId, 18)), onSelect: () => onDrawWith(null) },
            ...others.map((other) => {
                const disabled = soloDisabled || refusesDrawing(other.agentId);
                return {
                    id: other.agentId, label: t('pageChanges.twoAgents', { first: agent.label, second: other.name }),
                    subtitle: disabled ? disabledReason : t('pageChanges.eachDraws'), disabled,
                    icon: () => normalizeNodeForView(<View style={styles.pair}><View style={styles.pairFirst}>{mark(agent.agentId, 12)}</View><View style={styles.pairSecond}>{mark(other.agentId, 12)}</View></View>),
                    onSelect: () => onDrawWith(other),
                };
            }),
        ] }] };
    }, [agent, agents, drawWith, onDrawWith, projectedAgents, serverId]);
    const agentName = agent?.label ?? null;
    const reachStep = React.useMemo((): SelectionListStep => {
        const icon = (name: 'sparkle' | 'lightning' | 'rocket') => function ReachIcon() { return <Icon name={name} size={18} color={theme.colors.text.secondary} />; };
        return { id: `${CHIP_KEY}.reach`, sections: [{ kind: 'static', id: 'reach', title: t('pageChanges.reach'), options: [
            ...(agentName === null ? [] : [{ id: 'agent', label: t('pageChanges.reachAgent', { agent: agentName }), subtitle: t('pageChanges.reachAgentBody'), icon: icon('sparkle'), onSelect: () => onReach('agent') }]),
            { id: 'page', label: t('pageChanges.reachPage'), subtitle: t('pageChanges.reachPageBody'), icon: icon('lightning'), onSelect: () => onReach('page') },
            { id: 'release', label: t('pageChanges.reachRelease'), subtitle: t('pageChanges.reachReleaseBody'), icon: icon('rocket'), onSelect: () => onReach('release') },
        ] }] };
    }, [agentName, onReach, theme]);
    return (
        <View testID="new-change.versions-choice">
            <View style={styles.count}>
                <Text variant="body" style={styles.label}>{t('pageChanges.howMany')}</Text>
                <SegmentedTabBar tabs={COUNT_TABS} activeTabId={String(versions)} role="radiogroup" testIDPrefix="new-change.versions" onSelectTab={(count) => onVersions(Number(count))} />
            </View>
            {step ? <SelectionList rootStep={step} selectedOptionId={drawWith?.agentId ?? agent?.agentId} onSelect={() => {}} onRequestClose={() => {}} optionPresentation="menu" /> : null}
            <SelectionList rootStep={reachStep} selectedOptionId={reach} onSelect={() => {}} onRequestClose={() => {}} optionPresentation="menu" />
        </View>
    );
});

/** The composer's own chip for it, beside its computer. */
export function createVersionsChip(choice: Choice): AgentInputExtraActionChip {
    const title = t('pageChanges.howManyVersions');
    const label = t('pageChanges.versionsChip', { count: choice.versions });
    return {
        key: CHIP_KEY,
        // Beside the computer and the folder: what this start is about.
        controlId: 'organization',
        placement: { id: CHIP_KEY, title, icon: 'sparkle', defaultPlacement: 'pinned', hasContent: true },
        labelPolicy: 'always',
        stabilityKey: `${choice.versions}:${choice.drawWith?.agentId ?? ''}:${choice.agent?.targetKey ?? choice.agent?.agentId ?? ''}:${choice.reach}`,
        collapsedContentPopover: {
            title: t('pageChanges.versionsMenu'), label, header: { title: t('pageChanges.versionsMenu'), placement: 'label' }, openOnHover: false,
            icon: (tint) => normalizeNodeForView(<Icon name="sparkle" size={AGENT_INPUT_MENU_ICON_SIZE_PX} color={tint} />),
            renderContent: () => <VersionsChoiceContent {...choice} />,
        },
        render: ({ chipStyle, iconColor, textStyle, showLabel, chipAnchorRef, toggleCollapsedPopover }) => (
            <AgentInputRailChip ref={chipAnchorRef} testID="new-change.versions-chip" accessibilityRole="button" accessibilityLabel={`${title}: ${label}`}
                onPress={() => toggleCollapsedPopover?.(CHIP_KEY)} style={chipStyle}>
                {normalizeNodeForView(<Icon name="sparkle" size={AGENT_INPUT_CHIP_ICON_SIZE_PX} color={iconColor} style={AGENT_INPUT_CHIP_ICON_STYLE} />)}
                {showLabel ? <Text numberOfLines={1} style={textStyle}>{label}</Text> : null}
            </AgentInputRailChip>
        ),
    };
}

const styles = StyleSheet.create((theme) => ({
    count: { paddingHorizontal: theme.space.s12, paddingTop: theme.space.s12, paddingBottom: theme.space.s4, gap: theme.space.s8 },
    label: { color: theme.colors.text.secondary },
    pair: { width: 18, height: 18 },
    pairFirst: { position: 'absolute', left: 0, top: 0 },
    pairSecond: { position: 'absolute', right: 0, bottom: 0 },
}));
